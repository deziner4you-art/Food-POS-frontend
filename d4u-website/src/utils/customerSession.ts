// The website customer's sign-in: the saved profile plus the session token the
// server issued for it. A profile saved without a token (from before PINs) is
// not a sign-in any more.
const USER_KEY = 'd4u_web_user';
const TOKEN_KEY = 'd4u_web_token';

export function saveCustomerSession(customer: unknown, token: string) {
  localStorage.setItem(USER_KEY, JSON.stringify(customer));
  localStorage.setItem(TOKEN_KEY, token);
}

export function saveCustomerToken(token: string) {
  localStorage.setItem(TOKEN_KEY, token);
}

export function clearCustomerSession() {
  localStorage.removeItem(USER_KEY);
  localStorage.removeItem(TOKEN_KEY);
}

export function loadCustomer<T = any>(): T | null {
  try {
    const saved = localStorage.getItem(USER_KEY);
    if (saved && localStorage.getItem(TOKEN_KEY)) return JSON.parse(saved) as T;
  } catch {
    // unreadable entry: treat as signed out
  }
  clearCustomerSession();
  return null;
}

/** Headers for requests made as the signed-in customer. */
export function customerHeaders(extra: Record<string, string> = {}): Record<string, string> {
  const token = localStorage.getItem(TOKEN_KEY);
  return token ? { ...extra, 'X-Customer-Token': token } : extra;
}
