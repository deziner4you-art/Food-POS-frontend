import { BadRequestException } from '@nestjs/common';

// Line prices come from the catalog, never from the client: product (or chosen
// size) price + chosen add-ons (Modifier ids) + extra toppings (which are
// products of the "extra toppings" category, so they arrive as product ids).

export interface CatalogPriceOptions {
  // Website: only active products assigned to the ordering store may be sold.
  // POS: the till may hold a slightly older menu, so brand ownership is enough.
  requireSellable: boolean;
  // Clients that send no modifier_ids / topping_ids (an older cached POS or
  // website): 'modifiers' never goes below the catalog price for products that
  // have add-on groups; 'always' does so for every line (POS toppings can be
  // added to any product).
  keepHigherClientPrice: 'modifiers' | 'always';
}

export async function priceFromCatalog(
  prisma: any,
  storeId: number,
  brandId: number,
  items: any[],
  options: CatalogPriceOptions,
): Promise<any[]> {
  if (!Array.isArray(items) || items.length === 0 || items.length > 200) {
    throw new BadRequestException('Cart is empty.');
  }
  const productIdOf = (i: any) => Number(i?.product_id ?? i?.id);
  if (items.some((i) => !Number.isInteger(productIdOf(i)) || productIdOf(i) <= 0)) {
    throw new BadRequestException('Your cart has an invalid item. Please add it again.');
  }
  const toppingIdsOf = (i: any): number[] => (Array.isArray(i?.topping_ids) ? i.topping_ids.map(Number) : []);
  const ids = [...new Set(items.flatMap((i) => [productIdOf(i), ...toppingIdsOf(i)]))];
  const products: any[] = await prisma.product.findMany({
    where: {
      id: { in: ids },
      store: { brand_id: brandId },
      ...(options.requireSellable
        ? {
            is_active: true,
            OR: [{ store_id: storeId }, { assigned_stores: { some: { id: storeId } } }, { assigned_stores: { none: {} } }],
          }
        : {}),
    },
    include: {
      variants: true,
      categories: { select: { id: true, name: true } },
      modifierGroups: { include: { modifierGroup: { include: { modifiers: true } } } },
    },
  });
  const byId = new Map<number, any>(products.map((p) => [p.id, p]));

  return items.map((item) => {
    const productId = productIdOf(item);
    const product = byId.get(productId);
    if (!product) {
      throw new BadRequestException('An item in your cart is no longer available. Please add it again.');
    }
    let price = product.price;
    if (item.variant_id) {
      const variant = product.variants.find((v: any) => v.id === Number(item.variant_id));
      if (!variant) throw new BadRequestException(`The selected size of ${product.name} is no longer available.`);
      price = variant.price;
    }
    const modifiers: any[] = (product.modifierGroups ?? []).flatMap((g: any) => g.modifierGroup.modifiers);
    const sentIds = Array.isArray(item.modifier_ids) || Array.isArray(item.topping_ids);
    for (const id of Array.isArray(item.modifier_ids) ? item.modifier_ids : []) {
      const modifier = modifiers.find((m) => m.id === Number(id));
      if (!modifier) throw new BadRequestException(`An extra chosen for ${product.name} is no longer available.`);
      price += modifier.additional_price;
    }
    for (const id of toppingIdsOf(item)) {
      const topping = byId.get(id);
      const isTopping = topping?.categories?.some((c: any) => String(c.name).toLowerCase() === 'extra toppings');
      if (!isTopping) throw new BadRequestException(`A topping chosen for ${product.name} is no longer available.`);
      price += topping.price;
    }
    if (!sentIds && (options.keepHigherClientPrice === 'always' || modifiers.length > 0)) {
      price = Math.max(price, Number(item.price) || 0);
    }
    return {
      ...item,
      product_id: productId,
      category_id: product.categories?.[0]?.id,
      price: Math.round(price * 100) / 100,
      quantity: Math.max(1, Math.floor(Number(item.quantity ?? item.qty) || 1)),
    };
  });
}
