// Latest trade price per symbol, in memory. `at` is when we received it, so
// order routes can refuse to fill at a price from minutes ago (feed dropped,
// stock market closed, ...).
const priceStore = new Map<string, { price: number; at: number }>();

// A price older than this is not good enough to open/close a position at.
export const MAX_PRICE_AGE_MS = 2 * 60 * 1000;

export function set(symbol: string, price: number) {
  if (!Number.isFinite(price) || price <= 0) return;
  priceStore.set(symbol, { price, at: Date.now() });
}

// Latest price regardless of age
export function get(symbol: string) {
  return priceStore.get(symbol)?.price;
}

// Latest price only if it is recent enough to trade on
export function getFresh(symbol: string, maxAgeMs = MAX_PRICE_AGE_MS) {
  const entry = priceStore.get(symbol);
  if (!entry || Date.now() - entry.at > maxAgeMs) return undefined;
  return entry.price;
}

export function clear() {
  priceStore.clear();
}
