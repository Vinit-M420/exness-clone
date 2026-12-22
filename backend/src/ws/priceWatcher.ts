import { openPosition } from "./openPosition";
import { closePosition } from "./closePosition";
import { redisClient } from "../redis/client";

// Trades arrive many times a second. Run at most one scan per symbol at a
// time; ticks that land while a scan is running collapse into one follow-up
// scan at the latest price, so bursts can't pile up concurrent scans.
const running = new Set<string>();
const pendingPrice = new Map<string, number>();

// Never rejects - safe to call without awaiting.
export async function priceWatcher(symbol: string, currentPrice: number): Promise<void> {
  if (running.has(symbol)) {
    pendingPrice.set(symbol, currentPrice);
    return;
  }
  running.add(symbol);
  try {
    let price: number | undefined = currentPrice;
    while (price !== undefined) {
      pendingPrice.delete(symbol);
      try {
        await scan(symbol, price);
      } catch (error) {
        console.error(`[PriceWatcher] Scan failed for ${symbol} @ ${price}:`, error);
      }
      price = pendingPrice.get(symbol);
    }
  } finally {
    running.delete(symbol);
  }
}

// ZREM returns how many members it removed, so exactly one caller "wins" an
// order even if another process/scan saw it in the same range. Losing
// callers skip it - no double fills or double closes.
async function claim(key: string, orderId: string) {
  return (await redisClient.zrem(key, orderId)) === 1;
}

// If execution fails after the claim, the order is no longer in Redis; the
// periodic reconcile (redis/rebuildTriggers.ts) puts it back from Postgres.
async function run(label: string, orderId: string, fn: () => Promise<unknown>) {
  try {
    await fn();
  } catch (error) {
    console.error(`[PriceWatcher] ${label} failed for order ${orderId}:`, error);
  }
}

export async function scan(symbol: string, price: number) {
  const k = (kind: "trigger" | "sl" | "tp", side: "buy" | "sell") => `${kind}:${symbol}:${side}`;

  const [buyTriggers, sellTriggers, buySL, buyTP, sellSL, sellTP] = await Promise.all([
    // BUY limit fills once price drops to/below the trigger
    redisClient.zrangebyscore(k("trigger", "buy"), price, "+inf"),
    // SELL limit fills once price rises to/above the trigger
    redisClient.zrangebyscore(k("trigger", "sell"), "-inf", price),
    // BUY stop loss: price at/below SL; take profit: price at/above TP
    redisClient.zrangebyscore(k("sl", "buy"), price, "+inf"),
    redisClient.zrangebyscore(k("tp", "buy"), "-inf", price),
    // SELL stop loss: price at/above SL; take profit: price at/below TP
    redisClient.zrangebyscore(k("sl", "sell"), "-inf", price),
    redisClient.zrangebyscore(k("tp", "sell"), price, "+inf"),
  ]);

  for (const [side, ids] of [["buy", buyTriggers], ["sell", sellTriggers]] as const) {
    for (const orderId of ids) {
      if (!(await claim(k("trigger", side), orderId))) continue;
      console.log(`[Trigger] Filling ${side.toUpperCase()} limit ${orderId} @ ${price}`);
      await run("openPosition", orderId, () => openPosition(orderId, symbol, side, price));
    }
  }

  const exits = [
    ["buy", "stop_loss", "sl", buySL],
    ["buy", "take_profit", "tp", buyTP],
    ["sell", "stop_loss", "sl", sellSL],
    ["sell", "take_profit", "tp", sellTP],
  ] as const;

  for (const [side, reason, kind, ids] of exits) {
    for (const orderId of ids) {
      if (!(await claim(k(kind, side), orderId))) continue;
      // The position is closing - its other exit level must not fire too
      await redisClient.zrem(k(kind === "sl" ? "tp" : "sl", side), orderId);
      console.log(`[${kind.toUpperCase()}] Closing ${side.toUpperCase()} ${orderId} @ ${price}`);
      await run("closePosition", orderId, () => closePosition(orderId, symbol, price, reason));
    }
  }
}
