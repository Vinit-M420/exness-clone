import { redisClient } from "./client";

// Redis keys that make the price engine act on an order (see ws/priceWatcher.ts):
//   trigger:<symbol>:<side>  pending limit orders, score = trigger price
//   sl:<symbol>:<side>       open positions' stop loss, score = SL price
//   tp:<symbol>:<side>       open positions' take profit, score = TP price
// Postgres is the source of truth; these are a derived cache.

type OrderLike = {
  id: string;
  symbol: string;
  side: string;
  status: string;
  orderType?: string;
  triggerPrice?: string | number | null;
  stopLoss?: string | number | null;
  takeProfit?: string | number | null;
};

const num = (v: string | number | null | undefined) =>
  v === null || v === undefined || v === "" ? null : Number(v);

// Register whatever the order's current status needs watching. ZADD is
// idempotent (re-adding just updates the score).
export async function addOrderTriggers(order: OrderLike) {
  const trigger = num(order.triggerPrice);
  const sl = num(order.stopLoss);
  const tp = num(order.takeProfit);

  if (order.status === "pending" && trigger !== null) {
    await redisClient.zadd(`trigger:${order.symbol}:${order.side}`, trigger, order.id);
  }
  // SL/TP only watch open positions; pending orders register theirs on fill
  if (order.status === "open") {
    if (sl !== null) await redisClient.zadd(`sl:${order.symbol}:${order.side}`, sl, order.id);
    if (tp !== null) await redisClient.zadd(`tp:${order.symbol}:${order.side}`, tp, order.id);
  }
}

export async function removeOrderTriggers(order: Pick<OrderLike, "id" | "symbol" | "side">) {
  await Promise.all(
    (["trigger", "sl", "tp"] as const).map((kind) =>
      redisClient.zrem(`${kind}:${order.symbol}:${order.side}`, order.id)
    )
  );
}

// Replace an order's entries to match its (new) DB state
export async function syncOrderTriggers(order: OrderLike) {
  await removeOrderTriggers(order);
  await addOrderTriggers(order);
}

// For use after a DB commit: a Redis failure must not fail the request (the
// order already exists in Postgres). The periodic reconcile repairs it.
export async function bestEffort(label: string, fn: () => Promise<unknown>) {
  try {
    await fn();
  } catch (error) {
    console.error(`[Redis] ${label} failed (reconcile will repair):`, error);
  }
}
