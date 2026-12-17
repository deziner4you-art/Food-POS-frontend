import { Injectable, NotFoundException, ForbiddenException } from '@nestjs/common';
import { PrismaService } from '../../../database/prisma/prisma.service';
import * as xlsx from 'xlsx';
import * as path from 'path';
import * as os from 'os';

import { AppGateway } from '../../../app.gateway';

@Injectable()
export class InventoryService {
  constructor(
    private prisma: PrismaService,
    private gateway: AppGateway,
  ) {}

  // 1. Event Sourcing Sync (Offline-First support)
  // Receives an array of operations (+/-) from the Local POS when internet restores
  // Task #2R-G1b1: store_id was previously accepted but never used to scope
  // any transaction's inventory_id -- every entry was trusted and mutated
  // regardless of which store it actually belonged to. Every transaction's
  // item is now loaded and checked against store_id in a single batched
  // query BEFORE the mutating $transaction below even starts, so a batch
  // containing any foreign-store item is rejected in full, with zero writes.
  async syncOfflineTransactions(store_id: number, transactions: any[]) {
    const inventoryIds = transactions.map((t) => t.inventory_id);
    if (inventoryIds.length > 0) {
      const items = await this.prisma.inventoryItem.findMany({
        where: { id: { in: inventoryIds } },
        select: { id: true, store_id: true },
      });
      const itemsById = new Map(items.map((i) => [i.id, i]));
      for (const inventoryId of inventoryIds) {
        const item = itemsById.get(inventoryId);
        if (!item || item.store_id !== store_id) {
          throw new ForbiddenException(
            `Inventory item #${inventoryId} does not belong to store #${store_id}.`,
          );
        }
      }
    }

    // We use a transaction to guarantee data integrity across all synced items
    return this.prisma.$transaction(async (tx) => {
      let totalSynced = 0;
      for (const t of transactions) {
        // Log the append-only ledger entry
        await tx.inventoryTransactionLog.create({
          data: {
            inventory_id: t.inventory_id,
            operation: t.operation, // 'ADD' or 'SUBTRACT'
            amount: t.amount,
            reason: t.reason || 'Offline Sync',
            changed_by: t.changed_by,
          },
        });

        // Calculate the true balance increment/decrement safely (Atomic Operations)
        const modifier = t.operation === 'SUBTRACT' ? -t.amount : t.amount;

        await tx.inventoryItem.update({
          where: { id: t.inventory_id },
          data: {
            quantity: { increment: modifier }, // Atomic update prevents overwrites
          },
        });
        totalSynced++;
      }
      return { status: 'success', synced: totalSynced };
    });
  }

  // 2. Negative Inventory / Soft Block trigger
  // Used by branch manager to view items that went into negative during rush hours
  async getNegativeInventory(store_id: number) {
    return this.prisma.inventoryItem.findMany({
      where: {
        store_id,
        quantity: { lt: 0 }, // Red Alert items
      },
    });
  }

  // Low Stock Items (quantity <= reorder_level)
  async getLowStockItems(store_id: number) {
    return this.prisma.inventoryItem.findMany({
      where: {
        store_id,
        quantity: { lte: this.prisma.inventoryItem.fields.reorder_level },
      },
      orderBy: { quantity: 'asc' },
    });
  }

  // 3. Deduct Inventory for Order & Emit Soft Block Alert
  //
  // Idempotent + state-aware: an order's recipe stock is deducted AT MOST ONCE
  // (marker = the "Auto-deduct for Order #id" ledger rows, guarded by a per-order
  // advisory lock so concurrent/retried calls cannot both pass the check), and
  // never for an order that is VOIDED or whose kitchen ticket was CANCELLED —
  // stock must only leave for orders that really reached the kitchen.
  async deductForOrder(orderId: number): Promise<{ deducted: boolean; reason?: string }> {
    try {
      const order = (await this.prisma.order.findUnique({
        where: { id: orderId },
        include: {
          kot: true,
          items: { include: { product: { include: { recipe: { include: { ingredients: true } } } } } },
        },
      })) as any;

      if (!order) return { deducted: false, reason: 'ORDER_NOT_FOUND' };
      if (order.status === 'VOIDED') return { deducted: false, reason: 'ORDER_VOIDED' };
      if (order.kot && order.kot.status === 'CANCELLED') return { deducted: false, reason: 'KOT_CANCELLED' };

      const storeId = order.store_id;
      const marker = `Auto-deduct for Order #${order.id}`;
      const alerts: any[] = [];

      const deducted = await this.prisma.$transaction(async (tx) => {
        // Serialise concurrent deductions for the same order (namespace 4101).
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(4101, ${order.id}::int)`;
        const already = await tx.inventoryTransactionLog.findFirst({
          where: { reason: marker },
          select: { id: true },
        });
        if (already) return false;

        for (const item of order.items) {
          if (!item.product || !item.product.recipe || !item.product.recipe.ingredients) continue;

          for (const recipeItem of item.product.recipe.ingredients) {
            const deductionAmount = recipeItem.quantity * item.quantity;

            const updatedItem = await tx.inventoryItem.update({
              where: { id: recipeItem.inventory_id },
              data: { quantity: { decrement: deductionAmount } },
            });

            await tx.inventoryTransactionLog.create({
              data: {
                inventory_id: recipeItem.inventory_id,
                operation: 'SUBTRACT',
                amount: deductionAmount,
                reason: marker,
                changed_by: order.created_by || 1,
              },
            });

            if (updatedItem.quantity < 0) {
              alerts.push({
                store_id: storeId,
                inventory_id: updatedItem.id,
                name: updatedItem.name,
                balance: updatedItem.quantity,
              });
            }
          }
        }
        return true;
      });

      // Emit only after the transaction committed.
      for (const alert of alerts) this.gateway.server.emit('negative_inventory_alert', alert);
      return { deducted, reason: deducted ? undefined : 'ALREADY_DEDUCTED' };
    } catch (e) {
      console.error(`[InventoryService] Error deducting for order ${orderId}:`, e);
      return { deducted: false, reason: 'ERROR' };
    }
  }

  // 3b. Give stock back for a voided order — only what deductForOrder took, only once.
  async restoreForVoidedOrder(orderId: number, changedBy?: number): Promise<{ restored: boolean; reason?: string }> {
    try {
      const deductMarker = `Auto-deduct for Order #${orderId}`;
      const restoreMarker = `Void-restore for Order #${orderId}`;
      const restored = await this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(4101, ${orderId}::int)`;
        const deductions = await tx.inventoryTransactionLog.findMany({
          where: { reason: deductMarker },
        });
        if (deductions.length === 0) return false;
        const done = await tx.inventoryTransactionLog.findFirst({
          where: { reason: restoreMarker },
          select: { id: true },
        });
        if (done) return false;

        for (const d of deductions) {
          await tx.inventoryItem.update({
            where: { id: d.inventory_id },
            data: { quantity: { increment: d.amount } },
          });
          await tx.inventoryTransactionLog.create({
            data: {
              inventory_id: d.inventory_id,
              operation: 'ADD',
              amount: d.amount,
              reason: restoreMarker,
              changed_by: changedBy || d.changed_by || 1,
            },
          });
        }
        return true;
      });
      return { restored, reason: restored ? undefined : 'NOTHING_TO_RESTORE' };
    } catch (e) {
      console.error(`[InventoryService] Error restoring stock for order ${orderId}:`, e);
      return { restored: false, reason: 'ERROR' };
    }
  }

  // --- CRUD for Inventory Items ---
  async getInventoryItems(store_id: number) {
    return this.prisma.inventoryItem.findMany({
      where: { store_id },
      orderBy: { id: 'desc' },
    });
  }

  async getInventoryItem(id: number) {
    return this.prisma.inventoryItem.findUnique({
      where: { id },
      include: { recipes: true, transactions: true },
    });
  }

  async createInventoryItem(data: {
    store_id: number;
    name: string;
    quantity: number;
    unit: string;
    reorder_level?: number;
    unit_price?: number;
  }) {
    return this.prisma.inventoryItem.create({
      data: {
        store_id: data.store_id,
        name: data.name,
        quantity: data.quantity,
        unit: data.unit,
        reorder_level: data.reorder_level || 0,
        unit_price: data.unit_price || 0,
      },
    });
  }

  // Task #2R-G1b1: store_id was previously accepted but never used to scope
  // the inventory_id lookup at all -- a caller could record a purchase
  // against any store's item regardless of the declared store_id. The
  // ownership check below is added without touching the (still unresolved,
  // see the controller's STOP comment) question of which store_id values a
  // given caller may legitimately declare in the first place.
  async recordPurchase(
    store_id: number,
    inventory_id: number,
    quantity_bought: number,
    total_cost: number,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const item = await tx.inventoryItem.findUnique({
        where: { id: inventory_id },
      });
      if (!item) throw new Error('Inventory item not found');
      if (item.store_id !== store_id) {
        throw new ForbiddenException(
          `Inventory item #${inventory_id} does not belong to store #${store_id}.`,
        );
      }

      // Current stock value
      const currentQuantity = item.quantity > 0 ? item.quantity : 0;
      const currentTotalValue = currentQuantity * (item.unit_price || 0);

      // New stock value
      const newTotalValue = currentTotalValue + total_cost;
      const newTotalQuantity = currentQuantity + quantity_bought;

      // Weighted Average Unit Price
      const newUnitPrice = newTotalValue / newTotalQuantity;

      // Update Item
      const updatedItem = await tx.inventoryItem.update({
        where: { id: inventory_id },
        data: {
          quantity: { increment: quantity_bought },
          unit_price: newUnitPrice,
        },
      });

      // Log transaction
      await tx.inventoryTransactionLog.create({
        data: {
          inventory_id,
          operation: 'ADD',
          amount: quantity_bought,
          reason: `Purchased Stock (Cost: ${total_cost}, Avg: ${newUnitPrice.toFixed(2)})`,
          changed_by: 1, // Default user for now
        },
      });

      return { success: true, updatedItem };
    });
  }

  // --- STOCK ADJUSTMENT (+/-) ---
  async adjustStock(data: {
    inventory_id: number;
    operation: 'ADD' | 'SUBTRACT';
    amount: number;
    reason: string;
    changed_by?: number;
  }) {
    return this.prisma.$transaction(async (tx) => {
      const item = await tx.inventoryItem.findUnique({
        where: { id: data.inventory_id },
      });
      if (!item) throw new NotFoundException('Inventory item not found');

      const modifier = data.operation === 'SUBTRACT' ? -data.amount : data.amount;

      const updatedItem = await tx.inventoryItem.update({
        where: { id: data.inventory_id },
        data: {
          quantity: { increment: modifier },
        },
      });

      await tx.inventoryTransactionLog.create({
        data: {
          inventory_id: data.inventory_id,
          operation: data.operation,
          amount: data.amount,
          reason: data.reason || 'Manual Adjustment',
          changed_by: data.changed_by || 1,
        },
      });

      return { success: true, item: updatedItem };
    });
  }

  // --- ITEM TRANSACTION HISTORY ---
  async getItemHistory(inventory_id: number) {
    return this.prisma.inventoryTransactionLog.findMany({
      where: { inventory_id },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
  }

  // --- EXCEL IMPORT LOGIC ---
  async importExcelData(store_id: number) {
    // Look in the User's Downloads directory for the specific file
    const downloadsPath = path.join(os.homedir(), 'Downloads');
    const filePath = path.join(downloadsPath, 'Final NEW COSTING SHEET.xls');

    let workbook;
    try {
      workbook = xlsx.readFile(filePath);
    } catch (e) {
      throw new NotFoundException(
        `Excel file not found at ${filePath}. Please ensure the file exists.`,
      );
    }

    const uniqueItems = new Map<string, number>();

    for (const sheetName of workbook.SheetNames) {
      const sheet = workbook.Sheets[sheetName];
      const data = xlsx.utils.sheet_to_json(sheet, { header: 1 });

      for (const row of data as any[]) {
        if (!Array.isArray(row)) continue;

        for (let i = 0; i < row.length; i++) {
          if (
            typeof row[i] === 'string' &&
            row[i].trim() &&
            !row[i].toUpperCase().includes('TOTAL') &&
            !row[i].toUpperCase().includes('COST') &&
            !row[i].toUpperCase().includes('SALE')
          ) {
            if (
              typeof row[i + 1] === 'number' &&
              typeof row[i + 2] === 'number'
            ) {
              const itemName = row[i].trim().replace(/\s+/g, ' '); // normalize spaces
              const unitPrice = row[i + 2];

              // Exclude headers
              if (
                [
                  'ITEM',
                  'QTY',
                  'PRICE',
                  'DESCRIPTION',
                  'SR.NO',
                  'ITEM NAME',
                ].includes(itemName.toUpperCase())
              )
                continue;

              if (!uniqueItems.has(itemName)) {
                uniqueItems.set(itemName, unitPrice);
              }
              break;
            }
          }
        }
      }
    }

    let importedCount = 0;

    for (const [name, price] of uniqueItems.entries()) {
      // Check if it exists
      const existing = await this.prisma.inventoryItem.findFirst({
        where: { store_id, name: { equals: name, mode: 'insensitive' } },
      });

      if (!existing) {
        await this.prisma.inventoryItem.create({
          data: {
            store_id,
            name,
            quantity: 0,
            unit: 'unit', // default unit
            reorder_level: 0,
            unit_price: price,
          },
        });
        importedCount++;
      } else {
        // Optionally update the unit price if it already exists
        await this.prisma.inventoryItem.update({
          where: { id: existing.id },
          data: { unit_price: price },
        });
      }
    }

    return {
      success: true,
      message: `Extracted ${uniqueItems.size} unique raw materials. Imported ${importedCount} new items to DB.`,
      itemsExtracted: uniqueItems.size,
    };
  }

  async updateInventoryItem(
    id: number,
    data: {
      name?: string;
      quantity?: number;
      unit?: string;
      reorder_level?: number;
      unit_price?: number;
    },
  ) {
    return this.prisma.inventoryItem.update({
      where: { id },
      data,
    });
  }

  async deleteInventoryItem(id: number) {
    return this.prisma.$transaction(async (tx) => {
      await tx.inventoryTransactionLog.deleteMany({
        where: { inventory_id: id },
      });
      return tx.inventoryItem.delete({
        where: { id },
      });
    });
  }
}
