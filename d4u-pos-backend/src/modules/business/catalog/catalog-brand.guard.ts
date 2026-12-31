import { CanActivate, ExecutionContext, ForbiddenException, Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PrismaService } from '../../../database/prisma/prisma.service';
import { resolveCallerScope } from '../../../common/utils/caller-scope.util';
import { IS_PUBLIC_KEY } from '../../../common/decorators/public.decorator';

export type CatalogResource =
  | 'store'
  | 'menu'
  | 'categoryGroup'
  | 'category'
  | 'product'
  | 'modifierGroup'
  | 'modifier'
  | 'availabilityRule'
  | 'recipe';

const OWNED_ID_KEY = 'catalog:ownedId';
/** Says what the `:id` route parameter of a handler refers to. */
export const OwnedId = (resource: CatalogResource) => SetMetadata(OWNED_ID_KEY, resource);

/** Request field names (params, query, body) that point at a brand-owned record. */
const FIELDS: Record<string, CatalogResource> = {
  store_id: 'store',
  store_ids: 'store',
  assigned_store_ids: 'store',
  menu_id: 'menu',
  category_group_id: 'categoryGroup',
  category_id: 'category',
  category_ids: 'category',
  product_id: 'product',
  product_ids: 'product',
  modifier_group_id: 'modifierGroup',
  modifier_group_ids: 'modifierGroup',
  group_id: 'modifierGroup',
  availability_rule_id: 'availabilityRule',
  recipe_id: 'recipe',
};

const byStore = { store: { select: { brand_id: true } } } as const;

/** Prisma delegate and how to read the owning brand from one of its rows. */
const BRAND_OF: Record<CatalogResource, { model: string; select: object; brand: (row: any) => number | undefined }> = {
  store: { model: 'store', select: { brand_id: true }, brand: (r) => r.brand_id },
  menu: { model: 'menu', select: { brand_id: true }, brand: (r) => r.brand_id },
  categoryGroup: { model: 'categoryGroup', select: { menu: { select: { brand_id: true } } }, brand: (r) => r.menu?.brand_id },
  category: { model: 'category', select: { store_id: true }, brand: () => undefined },
  product: { model: 'product', select: byStore, brand: (r) => r.store?.brand_id },
  modifierGroup: { model: 'modifierGroup', select: byStore, brand: (r) => r.store?.brand_id },
  modifier: {
    model: 'modifier',
    select: { modifierGroup: { select: byStore } },
    brand: (r) => r.modifierGroup?.store?.brand_id,
  },
  availabilityRule: { model: 'availabilityRule', select: byStore, brand: (r) => r.store?.brand_id },
  recipe: { model: 'recipe', select: byStore, brand: (r) => r.store?.brand_id },
};

/**
 * Tenant boundary of the Menu Builder: every record a request names must belong
 * to the caller's brand. Super Admin is exempt; public routes are untouched.
 */
@Injectable()
export class CatalogBrandGuard implements CanActivate {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [context.getHandler(), context.getClass()])) {
      return true;
    }
    const req = context.switchToHttp().getRequest();
    const scope = await resolveCallerScope(this.prisma, req.user);
    if (scope.isSuperAdmin) return true;

    const brandId = scope.brandId ?? (await this.tokenBrand(req.user));
    if (!brandId) throw new ForbiddenException('Unable to resolve your brand.');

    const wanted = new Map<CatalogResource, Set<number>>();
    const add = (resource: CatalogResource, value: unknown) => {
      for (const v of Array.isArray(value) ? value : [value]) {
        const id = Number(v);
        if (!Number.isInteger(id) || id <= 0) continue;
        if (!wanted.has(resource)) wanted.set(resource, new Set());
        wanted.get(resource)!.add(id);
      }
    };
    const scan = (source: any) => {
      if (!source || typeof source !== 'object') return;
      for (const [key, value] of Object.entries(source)) {
        if (FIELDS[key]) add(FIELDS[key], value);
        if (key === 'brand_id' && value != null && Number(value) !== brandId) this.deny();
      }
    };

    scan(req.params);
    scan(req.query);
    scan(req.body);
    for (const variant of Array.isArray(req.body?.variants) ? req.body.variants : []) scan(variant);
    // Category-group reorder names its targets as items[].id.
    for (const item of Array.isArray(req.body?.items) ? req.body.items : []) add('categoryGroup', item?.id);

    const ownedId = this.reflector.get<CatalogResource>(OWNED_ID_KEY, context.getHandler());
    if (ownedId) add(ownedId, req.params?.id);

    for (const [resource, ids] of wanted) await this.assertOwned(resource, [...ids], brandId);
    return true;
  }

  private async assertOwned(resource: CatalogResource, ids: number[], brandId: number): Promise<void> {
    const { model, select, brand } = BRAND_OF[resource];
    // Records that do not exist are left to the handler (404 / nothing to change).
    let rows: any[] = await (this.prisma as any)[model].findMany({ where: { id: { in: ids } }, select });
    if (resource === 'category') {
      // Category has no relation to its creator store, only the id.
      const stores = await this.prisma.store.findMany({
        where: { id: { in: rows.map((r) => r.store_id) } },
        select: { id: true, brand_id: true },
      });
      if (rows.some((r) => stores.find((s) => s.id === r.store_id)?.brand_id !== brandId)) this.deny();
      return;
    }
    if (rows.some((r) => brand(r) !== brandId)) this.deny();
  }

  /** Waiter tablets have no user row; their token still names the workspace. */
  private async tokenBrand(user: any): Promise<number | null> {
    if (Number(user?.active_brand_id) > 0) return Number(user.active_brand_id);
    if (!(Number(user?.active_store_id) > 0)) return null;
    const store = await this.prisma.store.findUnique({
      where: { id: Number(user.active_store_id) },
      select: { brand_id: true },
    });
    return store?.brand_id ?? null;
  }

  private deny(): never {
    throw new ForbiddenException('You do not have access to this brand.');
  }
}
