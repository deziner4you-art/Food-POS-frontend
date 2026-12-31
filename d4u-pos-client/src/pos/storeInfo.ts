import { useEffect, useState } from 'react';
import { apiFetch } from './api';

/** What this branch prints on receipts; set in Admin > Store Info. */
export interface StoreInfo {
  brand_name: string;
  store_name: string;
  address: string;
  phone: string;
  footer: string;
}

const cacheKey = (storeId: number) => `d4u_receipt_info_${storeId}`;

export function cachedStoreInfo(storeId?: number): StoreInfo | null {
  if (!storeId) return null;
  try {
    return JSON.parse(localStorage.getItem(cacheKey(storeId)) || 'null');
  } catch {
    return null;
  }
}

/** Last known copy is used offline; refreshed on focus so admin edits show up. */
export function useStoreInfo(storeId?: number): StoreInfo | null {
  const [info, setInfo] = useState<StoreInfo | null>(() => cachedStoreInfo(storeId));
  useEffect(() => {
    if (!storeId) return;
    let cancelled = false;
    setInfo(cachedStoreInfo(storeId));
    const load = async () => {
      try {
        const res = await apiFetch(`/stores/${storeId}/receipt-info`, { auth: true });
        if (!res.ok) return;
        const data = await res.json();
        localStorage.setItem(cacheKey(storeId), JSON.stringify(data));
        if (!cancelled) setInfo(data);
      } catch {
        // offline: keep the cached copy
      }
    };
    void load();
    window.addEventListener('focus', load);
    return () => {
      cancelled = true;
      window.removeEventListener('focus', load);
    };
  }, [storeId]);
  return info;
}
