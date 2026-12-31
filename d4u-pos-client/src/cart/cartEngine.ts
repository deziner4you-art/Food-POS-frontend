import { sumLineItems } from '../utils/cartTotals';
import type { CartLineItem } from './cartTypes';
import type { CartModifier } from '../pos/types';

/**
 * Adds a product (optionally a specific variant, optionally with Extra
 * Toppings/modifiers) to the cart, merging into an existing line only when
 * variant AND modifier selection are identical -- two different topping
 * combos on the same size must stay separate lines, not silently merge
 * quantities.
 */
export function addToCart(cart: CartLineItem[], product: any, variant?: any, modifiers?: CartModifier[]): CartLineItem[] {
  const modifierKey = modifiers && modifiers.length > 0
    ? modifiers.map(m => m.modifierId).sort((a, b) => a - b).join(',')
    : '';
  const cartItemId = variant ? `${product.id}-${variant.id}` : `${product.id}`;
  const fullCartItemId = modifierKey ? `${cartItemId}::${modifierKey}` : cartItemId;
  const existing = cart.find(item => (item.cartItemId || item.id) === fullCartItemId);
  if (existing) {
    return cart.map(item =>
      (item.cartItemId || item.id) === fullCartItemId ? { ...item, qty: item.qty + 1 } : item
    );
  }
  const basePrice = variant ? variant.price : product.price;
  const modifierTotal = (modifiers || []).reduce((sum, m) => sum + (m.price || 0), 0);
  const priceToUse = basePrice + modifierTotal;
  const baseName = variant ? `${product.name} (${variant.name})` : product.name;
  const nameToUse = modifiers && modifiers.length > 0 ? `${baseName} + ${modifiers.map(m => m.name).join(', ')}` : baseName;
  return [...cart, {
    ...product,
    cartItemId: fullCartItemId,
    name: nameToUse,
    price: priceToUse,
    variant_id: variant?.id,
    modifiers: modifiers && modifiers.length > 0 ? modifiers : undefined,
    qty: 1,
  }];
}

/**
 * The chosen add-ons of a cart line, split the way the server prices them:
 * real Modifier ids, and extra-topping product ids.
 */
export function lineExtraIds(item: { modifiers?: CartModifier[] }): { modifier_ids: number[]; topping_ids: number[] } {
  const modifiers = item.modifiers || [];
  const ids = (toppings: boolean) =>
    modifiers.filter(m => (String(m.groupId) === 'extra-toppings') === toppings).map(m => Number(m.modifierId));
  return { modifier_ids: ids(false), topping_ids: ids(true) };
}

/** Adjusts a line's quantity by delta; the line is dropped once quantity reaches 0 (existing behavior). */
export function updateCartItemQty(cart: CartLineItem[], id: string | number, delta: number): CartLineItem[] {
  return cart
    .map(item => {
      if ((item.cartItemId || item.id) === id) {
        const newQty = item.qty + delta;
        return newQty > 0 ? { ...item, qty: newQty } : null;
      }
      return item;
    })
    .filter((item): item is CartLineItem => item !== null);
}

/** Explicitly removes a line from the cart regardless of quantity. */
export function removeCartItem(cart: CartLineItem[], id: string | number): CartLineItem[] {
  return cart.filter(item => (item.cartItemId || item.id) !== id);
}

function campaignAppliesToProduct(camp: any, product: any, storeId?: number): boolean {
  const hasStoreTarget = camp.target_stores?.length > 0;
  const hasCategoryTarget = camp.target_categories?.length > 0;
  const hasProductTarget = camp.target_products?.length > 0;

  const storeMatches = hasStoreTarget ? camp.target_stores.some((s: any) => s.id === storeId) : true;
  const categoryMatches = hasCategoryTarget ? camp.target_categories.some((c: any) => c.id === product.category_id) : true;
  const productMatches = hasProductTarget ? camp.target_products.some((p: any) => p.id === product.id) : true;

  const isGlobal = !hasStoreTarget && !hasCategoryTarget && !hasProductTarget;
  if (isGlobal) return true;
  if (!storeMatches) return false;
  if (hasProductTarget) return productMatches;
  if (hasCategoryTarget) return categoryMatches;
  return true;
}

/** Promotional per-product discount %, based on published campaigns targeting stores/categories/products. */
export function getProductDiscount(product: any, activeCampaigns: any[], storeId?: number): number {
  // No exclusions for sizes or add-on items: the server discounts them too
  // (pricing.service.ts), and an offline till must charge what it will record.
  let maxDiscount = 0;
  for (const camp of activeCampaigns) {
    if (!camp.published_pos || camp.campaign_type === 'BOGO') continue;
    if (!campaignAppliesToProduct(camp, product, storeId)) continue;

    const pct = camp.campaign_type === 'FLAT'
      ? (product.price > 0 ? Math.min(100, ((camp.flat_discount_amount || 0) / product.price) * 100) : 0)
      : camp.discount_pct;

    if (pct > maxDiscount) maxDiscount = pct;
  }
  return maxDiscount;
}

/**
 * True if this product is already covered by an active, POS-published
 * company promotion (percentage/flat discount OR BOGO, as either the buy or
 * get product) — the single check reused everywhere a manual discount,
 * coupon, or loyalty redemption needs to be blocked.
 */
export function hasActiveCompanyPromotion(product: any, activeCampaigns: any[], storeId?: number): boolean {
  for (const camp of activeCampaigns) {
    if (!camp.published_pos) continue;
    if (camp.campaign_type === 'BOGO') {
      if (camp.buy_product_id === product.id || camp.get_product_id === product.id) return true;
    } else if (campaignAppliesToProduct(camp, product, storeId)) {
      return true;
    }
  }
  return false;
}

/** Active, POS-published BOGO campaigns — used for the "BOGO Deals" section and per-item badges. */
export function getActiveBogoCampaigns(activeCampaigns: any[]): any[] {
  return activeCampaigns.filter(c => c.published_pos && c.campaign_type === 'BOGO');
}

export interface BogoApplication {
  campaignId: number;
  title: string;
  getProductId: number;
  rewardUnits: number;
  discount: number;
}

/**
 * Mirrors the backend's BOGO rule exactly (pos-orders/pricing.service.ts):
 * both the buy product (>= buy_qty) and the get product must already be in
 * the cart; the reward discounts the get-product line rather than
 * auto-adding items. No manual calculation — this is the one place BOGO
 * discount is computed client-side, kept in lockstep with the server.
 */
export function applyBogoRewards(cart: CartLineItem[], activeCampaigns: any[]): BogoApplication[] {
  const applications: BogoApplication[] = [];
  for (const camp of getActiveBogoCampaigns(activeCampaigns)) {
    const buyItem = cart.find(i => i.id === camp.buy_product_id);
    const getItem = cart.find(i => i.id === camp.get_product_id);
    if (!buyItem || !getItem || buyItem.qty < camp.buy_qty) continue;

    const eligibleSets = Math.floor(buyItem.qty / camp.buy_qty);
    const rewardUnits = Math.min(getItem.qty, eligibleSets * camp.reward_qty);
    if (rewardUnits <= 0) continue;

    const discount = camp.reward_type === 'PERCENTAGE'
      ? getItem.price * rewardUnits * ((camp.discount_pct || 100) / 100)
      : getItem.price * rewardUnits;

    applications.push({ campaignId: camp.id, title: camp.title, getProductId: getItem.id, rewardUnits, discount });
  }
  return applications;
}

/** Active, POS-published Free Gift campaigns — mirrors getActiveBogoCampaigns for the gift type. */
export function getActiveFreeGiftCampaigns(activeCampaigns: any[]): any[] {
  return activeCampaigns.filter(c => c.published_pos && c.campaign_type === 'FREE_GIFT');
}

export interface FreeGiftApplication {
  campaignId: number;
  title: string;
  giftProductId: number;
  giftProductName: string;
  discount: number;
}

/**
 * Mirrors the backend's Free Gift rule: once subtotal crosses min_spend, the
 * configured gift product is treated as free (its price becomes the
 * discount) — not physically added to the cart, so the UI must display it as
 * a "+1 Free X" line for the cashier/customer to see.
 */
export function getEligibleFreeGifts(subTotal: number, activeCampaigns: any[]): FreeGiftApplication[] {
  const applications: FreeGiftApplication[] = [];
  for (const camp of getActiveFreeGiftCampaigns(activeCampaigns)) {
    if (camp.min_spend == null || !camp.gift_product_id) continue;
    if (subTotal < camp.min_spend) continue;
    applications.push({
      campaignId: camp.id,
      title: camp.title,
      giftProductId: camp.gift_product_id,
      giftProductName: camp.giftProduct?.name || 'Gift Item',
      discount: camp.giftProduct?.price || 0,
    });
  }
  return applications;
}

/**
 * Bundle/Combo: a fixed price for a matched set of products, all present in
 * the cart with at least 1 unit each. Combos use the exact same mechanic —
 * one execution path for both, matching the backend.
 */
export function getActiveBundleCampaigns(activeCampaigns: any[]): any[] {
  return activeCampaigns.filter(c => c.published_pos && ['BUNDLE', 'COMBO'].includes(c.campaign_type));
}

export function applyBundleDiscounts(cart: CartLineItem[], activeCampaigns: any[]): { campaignId: number; title: string; discount: number }[] {
  const applications: { campaignId: number; title: string; discount: number }[] = [];
  for (const camp of getActiveBundleCampaigns(activeCampaigns)) {
    const bundleProducts = camp.bundle_products || [];
    if (bundleProducts.length === 0 || camp.bundle_price == null) continue;
    const allPresent = bundleProducts.every((p: any) => cart.some(i => i.id === p.id && i.qty >= 1));
    if (!allPresent) continue;

    const componentTotal = bundleProducts.reduce((sum: number, p: any) => {
      const item = cart.find(i => i.id === p.id);
      return sum + (item ? item.price : 0);
    }, 0);
    const discount = Math.max(0, componentTotal - camp.bundle_price);
    if (discount > 0) applications.push({ campaignId: camp.id, title: camp.title, discount });
  }
  return applications;
}

export interface OrderTotals {
  subTotal: number;
  promoDiscountAmount: number;
  bogoDiscountAmount: number;
  bundleDiscountAmount: number;
  giftDiscountAmount: number;
  afterPromo: number;
  discountAmount: number;
  loyaltyDiscount: number;
  itemLoyaltyDiscount: number;
  deliveryLoyaltyDiscount: number;
  pointsRedeemed: number;
  totalDiscountAmount: number;
  afterDiscount: number;
  tax: number;
  deliveryFee: number;
  grandTotal: number;
  bogoApplications: BogoApplication[];
  bundleApplications: { campaignId: number; title: string; discount: number }[];
  giftApplications: FreeGiftApplication[];
}

export interface LoyaltyRedemptionInput {
  pointsToRedeem: number;
  pointValue: number;
  availablePoints: number;
}

/**
 * Full cart -> bill pipeline: subtotal, per-product promo + BOGO discount,
 * then manual discount — but ONLY on items that don't already carry an
 * active company promotion (promotion-priority rule: a company promo blocks
 * manual discount/coupon/loyalty on the same item, everywhere this function
 * is used).
 */
export function calculateOrderTotals(
  cart: CartLineItem[],
  activeCampaigns: any[],
  storeId: number | undefined,
  discountPercent: number,
  taxRate: number = 0.10,
  // Delivery fee only ever applies for a Delivery order, mirroring
  // PricingService.calculatePricing()'s server-side formula exactly so the
  // cashier's screen/printed bill always matches what actually gets billed.
  delivery: { isDelivery: boolean; fee: number; freeThreshold: number } = { isDelivery: false, fee: 0, freeThreshold: 0 },
  // Loyalty Points redemption -- mirrors PricingService.calculatePricing()'s
  // server-side split exactly (items first, delivery fee absorbs the rest),
  // so this is a preview only; the backend independently recomputes and
  // caps the real amount at order-creation time.
  loyalty: LoyaltyRedemptionInput = { pointsToRedeem: 0, pointValue: 0, availablePoints: 0 }
): OrderTotals {
  const subTotal = sumLineItems(cart);
  const promoDiscountAmount = cart.reduce((sum, item) => {
    const pct = getProductDiscount(item, activeCampaigns, storeId);
    return sum + item.price * item.qty * (pct / 100);
  }, 0);

  const bogoApplications = applyBogoRewards(cart, activeCampaigns);
  const bogoDiscountAmount = bogoApplications.reduce((sum, a) => sum + a.discount, 0);

  const bundleApplications = applyBundleDiscounts(cart, activeCampaigns);
  const bundleDiscountAmount = bundleApplications.reduce((sum, a) => sum + a.discount, 0);

  const giftApplications = getEligibleFreeGifts(subTotal, activeCampaigns);
  const giftDiscountAmount = giftApplications.reduce((sum, a) => sum + a.discount, 0);

  const afterPromo = subTotal - promoDiscountAmount - bogoDiscountAmount - bundleDiscountAmount - giftDiscountAmount;

  // Promotion-priority rule, per-item: a manual bill discount / loyalty
  // redemption must never stack on top of an item that already carries a
  // company promotion — but it should still apply normally to the rest of
  // the cart. Base the manual discount on the post-promo value of only the
  // NOT-already-promoted lines, rather than zeroing the whole bill out just
  // because one item in the cart happens to be on promotion.
  const discountEligibleSubtotal = cart.reduce((sum, item) => {
    if (hasActiveCompanyPromotion(item, activeCampaigns, storeId)) return sum;
    const pct = getProductDiscount(item, activeCampaigns, storeId);
    return sum + item.price * item.qty * (1 - pct / 100);
  }, 0);
  const discountAmount = discountEligibleSubtotal * (discountPercent / 100);
  // What's left of the eligible (non-promo) subtotal after the manual
  // discount -- loyalty redemption applies on top of that remainder, never
  // stacking past 100% of the eligible portion combined.
  const remainingEligibleForLoyalty = Math.max(0, discountEligibleSubtotal - discountAmount);

  // Base delivery fee, computed BEFORE loyalty -- mirrors the backend's
  // pre-loyalty threshold check exactly (see PricingService.calculatePricing
  // for why: avoids a circular dependency and keeps redemption from also
  // unlocking a threshold it wouldn't have reached on its own).
  let baseDeliveryFee = 0;
  if (delivery.isDelivery) {
    const preLoyaltyAfterDiscount = subTotal - promoDiscountAmount - bogoDiscountAmount - bundleDiscountAmount - giftDiscountAmount - discountAmount;
    const qualifiesForFreeDelivery = delivery.freeThreshold > 0 && preLoyaltyAfterDiscount >= delivery.freeThreshold;
    baseDeliveryFee = qualifiesForFreeDelivery ? 0 : delivery.fee;
  }

  // Loyalty Points redemption -- items first, delivery fee absorbs whatever
  // value is left over. Rounds down to a whole-point amount so the preview
  // never shows more discount than the points actually justify.
  let loyaltyDiscount = 0;
  let itemLoyaltyDiscount = 0;
  let deliveryLoyaltyDiscount = 0;
  let pointsRedeemed = 0;
  const requestedPoints = Math.max(0, Math.floor(loyalty.pointsToRedeem || 0));
  if (requestedPoints > 0 && loyalty.pointValue > 0) {
    const availablePoints = Math.min(requestedPoints, loyalty.availablePoints);
    const eligibleDeliveryBase = delivery.isDelivery ? baseDeliveryFee : 0;
    const totalEligible = remainingEligibleForLoyalty + eligibleDeliveryBase;
    const rawLoyaltyValue = Math.min(availablePoints * loyalty.pointValue, totalEligible);
    pointsRedeemed = Math.floor(rawLoyaltyValue / loyalty.pointValue);
    loyaltyDiscount = Math.round(pointsRedeemed * loyalty.pointValue * 100) / 100;
    itemLoyaltyDiscount = Math.min(loyaltyDiscount, remainingEligibleForLoyalty);
    deliveryLoyaltyDiscount = Math.round((loyaltyDiscount - itemLoyaltyDiscount) * 100) / 100;
  }

  const totalDiscountAmount = promoDiscountAmount + bogoDiscountAmount + bundleDiscountAmount + giftDiscountAmount + discountAmount + itemLoyaltyDiscount;
  const afterDiscount = subTotal - totalDiscountAmount;
  // Rounded here, at the source, rather than leaving accumulated float drift
  // (e.g. 1958.4180000000001) for every downstream display to individually
  // remember to .toFixed(2) -- one quick-cash button in Complete Payment was
  // missing that and showed the raw float straight to the cashier.
  const tax = Math.round(afterDiscount * taxRate * 100) / 100;
  const deliveryFee = Math.max(0, Math.round((baseDeliveryFee - deliveryLoyaltyDiscount) * 100) / 100);
  const grandTotal = Math.round((afterDiscount + tax + deliveryFee) * 100) / 100;
  return {
    subTotal, promoDiscountAmount, bogoDiscountAmount, bundleDiscountAmount, giftDiscountAmount,
    afterPromo, discountAmount, loyaltyDiscount, itemLoyaltyDiscount, deliveryLoyaltyDiscount, pointsRedeemed,
    totalDiscountAmount, afterDiscount, tax, deliveryFee, grandTotal,
    bogoApplications, bundleApplications, giftApplications,
  };
}
