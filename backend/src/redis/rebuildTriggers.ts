import { inArray } from "drizzle-orm";
import { db } from "../db";
import { orders } from "../db/schema";
import { addOrderTriggers } from "./orderTriggers";
import { subscribeSymbol } from "../ws/finnhub";

// Redis only holds a derived copy of order triggers (Postgres is the source
// of truth). Re-adding them from Postgres repairs:
//   - a Redis restart/flush (all sets empty, nothing would ever execute)
//   - a Redis write that failed after an order was committed
//   - an order the price engine claimed but failed to execute (DB blip)
// ZADD is idempotent, and openPosition/closePosition only act on an order in
// the expected status, so re-adding something already handled is harmless.
export async function rebuildTriggers() {
  const activeOrders = await db
    .select({
      id: orders.id,
      symbol: orders.symbol,
      side: orders.side,
      status: orders.status,
      orderType: orders.orderType,
      triggerPrice: orders.triggerPrice,
      stopLoss: orders.stopLoss,
      takeProfit: orders.takeProfit,
    })
    .from(orders)
    .where(inArray(orders.status, ["pending", "open"]));

  const symbols = new Set<string>();
  for (const order of activeOrders) {
    symbols.add(order.symbol);
    await addOrderTriggers(order);
  }

  // Prices must flow for every symbol an order is waiting on
  for (const symbol of symbols) subscribeSymbol(symbol);

  return { orders: activeOrders.length, symbols: symbols.size };
}

const RECONCILE_INTERVAL_MS = 60_000;

// Rebuild on boot, then keep reconciling in the background.
export function startTriggerReconciler() {
  let running = false;
  const tick = async (firstRun: boolean) => {
    if (running) return;
    running = true;
    try {
      const result = await rebuildTriggers();
      if (firstRun) {
        console.log(`[Reconcile] Restored ${result.orders} orders across ${result.symbols} symbols into Redis`);
      }
    } catch (error) {
      // Drizzle wraps the driver error; its own message is the whole SQL query
      const err = error as { message?: string; cause?: { message?: string } };
      console.error("[Reconcile] Failed to rebuild Redis triggers from Postgres:", err?.cause?.message ?? err?.message ?? error);
    } finally {
      running = false;
    }
  };
  void tick(true);
  const timer = setInterval(() => void tick(false), RECONCILE_INTERVAL_MS);
  return () => clearInterval(timer);
}
