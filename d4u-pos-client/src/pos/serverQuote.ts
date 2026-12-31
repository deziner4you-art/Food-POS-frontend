import { useCallback, useEffect, useState } from 'react';
import { apiFetch } from './api';

/** Server price of the cart: exactly what POST /pos-orders will charge. */
export interface ServerQuote {
  subtotal: number;
  total: number;
  tax: number;
  deliveryFee: number;
  loyaltyDiscount: number;
  itemLoyaltyDiscount: number;
  deliveryLoyaltyDiscount: number;
  pointsRedeemed: number;
  promotionDiscount: number;
  manualDiscount: number;
  couponDiscount: number;
  couponCode: string | null;
}

export async function fetchQuote(body: unknown): Promise<ServerQuote> {
  const res = await apiFetch('/pos-orders/quote', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    auth: true,
    body: JSON.stringify(body),
    timeoutMs: 8000,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message = Array.isArray(data?.message) ? data.message.join(', ') : data?.message;
    throw new Error(message || `Could not price this order (HTTP ${res.status}).`);
  }
  return data;
}

/**
 * Keeps a quote for the current cart. `quote` is null while it is being fetched
 * or when the server is unreachable; the screen then shows its local estimate.
 */
export function useServerQuote(body: object | null) {
  const signature = body ? JSON.stringify(body) : '';
  const [state, setState] = useState<{ signature: string; quote: ServerQuote } | null>(null);

  useEffect(() => {
    if (!signature) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const quote = await fetchQuote(JSON.parse(signature));
        if (!cancelled) setState({ signature, quote });
      } catch {
        if (!cancelled) setState(null);
      }
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [signature]);

  const quote = state && state.signature === signature ? state.quote : null;

  /** Quote for right now, for the moment money is taken. Null if unreachable. */
  const ensureQuote = useCallback(async (): Promise<ServerQuote | null> => {
    if (!signature) return null;
    try {
      const fresh = await fetchQuote(JSON.parse(signature));
      setState({ signature, quote: fresh });
      return fresh;
    } catch {
      return null;
    }
  }, [signature]);

  return { quote, ensureQuote };
}
