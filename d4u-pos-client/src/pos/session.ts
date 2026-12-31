import { BACKEND_URL } from '../config/backend';

// The POS ("/"), KDS ("/kitchen") and waiter tablet ("/waiter") are one build on
// one origin, so they share localStorage. Each keeps its own tokens and device
// id, which lets one browser stay signed in to all with different accounts. The
// app is chosen by the URL the page was loaded on.
export const IS_KDS = typeof window !== 'undefined' && /^\/kitchen\/?$/.test(window.location?.pathname ?? '');

export const IS_WAITER = typeof window !== 'undefined' && /^\/waiter\/?$/.test(window.location?.pathname ?? '');

const KEYS = {
  waiter: { device: 'd4u_waiter_auth_device_id', token: 'd4u_waiter_token', refresh: 'd4u_waiter_refresh_token' },
  pos: { device: 'd4u_pos_device_id', token: 'd4u_pos_token', refresh: 'd4u_pos_refresh_token' },
  kds: { device: 'd4u_kds_device_id', token: 'd4u_kds_token', refresh: 'd4u_kds_refresh_token' },
};
const { device: DEVICE_ID_KEY, token: TOKEN_KEY, refresh: REFRESH_TOKEN_KEY } = IS_KDS ? KEYS.kds : IS_WAITER ? KEYS.waiter : KEYS.pos;

// Tablets paired before the waiter had its own key kept their token in the POS one.
if (IS_WAITER && !localStorage.getItem(TOKEN_KEY)) {
  try {
    const old = localStorage.getItem(KEYS.pos.token) ?? '';
    if (JSON.parse(atob(old.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).role === 'Waiter') {
      localStorage.setItem(TOKEN_KEY, old);
    }
  } catch { /* no token to carry over */ }
}

export const getAccessToken = () => localStorage.getItem(TOKEN_KEY) ?? '';

/** A Chef who signs in on the POS link is handed over to the KDS session, leaving the POS one alone. */
export function storeKdsSession(user: unknown, accessToken: string, refreshToken?: string) {
  localStorage.setItem(KEYS.kds.device, getDeviceId()); // the refresh token is bound to this device id
  localStorage.setItem(KEYS.kds.token, accessToken);
  if (refreshToken) localStorage.setItem(KEYS.kds.refresh, refreshToken);
  localStorage.setItem('d4u_kds_user', JSON.stringify(user));
}

/**
 * Stable per-device identifier the backend's refresh-token rotation ties
 * sessions to (see RefreshTokenDto.device_id, @IsNotEmpty). Generated once
 * and reused across logins on this machine/browser.
 */
export function getDeviceId(): string {
  let id = localStorage.getItem(DEVICE_ID_KEY);
  if (!id) {
    id = `pos-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    localStorage.setItem(DEVICE_ID_KEY, id);
  }
  return id;
}

export function storeTokens(accessToken: string, refreshToken?: string) {
  localStorage.setItem(TOKEN_KEY, accessToken);
  if (refreshToken) localStorage.setItem(REFRESH_TOKEN_KEY, refreshToken);
}

export function clearTokens() {
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(REFRESH_TOKEN_KEY);
}

/**
 * The POS access token expires after 1 hour (see auth.service.ts login()),
 * but a POS terminal is meant to stay logged in for a full shift. Without
 * this, every API call in the app would silently start failing with
 * "Invalid or expired authentication token" once the hour is up — this is
 * called proactively (see POSApp's refresh interval) well before that happens.
 *
 * The backend rotates refresh tokens on every use and treats presenting an
 * already-used one as reuse/theft, revoking ALL sessions for that user
 * (auth.service.ts refreshTokens()). React StrictMode double-invokes mount
 * effects in dev, and any other accidental concurrent caller would do the
 * same — two calls firing back-to-back both read the same stored refresh
 * token before either writes the rotated one back, so the loser gets its
 * token flagged as reused and nukes every session on that device. This
 * in-flight guard collapses concurrent calls into the single underlying
 * request so that race can't happen.
 */
let inFlightRefresh: Promise<boolean> | null = null;

export function refreshAccessToken(): Promise<boolean> {
  if (inFlightRefresh) return inFlightRefresh;

  inFlightRefresh = (async () => {
    const refreshToken = localStorage.getItem(REFRESH_TOKEN_KEY);
    if (!refreshToken) return false;

    try {
      const res = await fetch(`${BACKEND_URL}/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: refreshToken, device_id: getDeviceId() }),
      });
      if (!res.ok) return false;
      const data = await res.json();
      if (!data?.access_token) return false;
      storeTokens(data.access_token, data.refresh_token);
      return true;
    } catch (e) {
      console.error('Silent token refresh failed:', e);
      return false;
    }
  })();

  return inFlightRefresh.finally(() => { inFlightRefresh = null; });
}
