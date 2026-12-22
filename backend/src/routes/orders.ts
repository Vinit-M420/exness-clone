import { config } from "../config";
import { db } from "../db";
import { Hono } from "hono";
import { jwt } from "hono/jwt";
import { get, getFresh } from "../ws/priceStore";
import { eq, and, gte, sql, desc } from "drizzle-orm"
import { HttpStatusCode } from "../schemas/http_response";
import { orders, wallet_transactions, wallets } from "../db/schema";
import { EditOrderSchema, LimitOrderRequestSchema, MarketOrderRequestSchema } from "../schemas/market_order";
import { validationErrorBody } from "../schemas/validation";
import { validateExitLevels } from "../funcs/orderLevels";
import { subscribeSymbol } from "../ws/finnhub";
import { addOrderTriggers, bestEffort, removeOrderTriggers, syncOrderTriggers } from "../redis/orderTriggers";
import { getOrCreateWallet, isUniqueViolation } from "../db/wallets";

const orderRouter = new Hono();

const LEVERAGE = 10; // fixed for now; openPosition.ts uses the same

class InsufficientBalanceError extends Error {
  constructor() { super("Insufficient balance"); }
}
class OrderStateChangedError extends Error {
  constructor() { super("This order was just filled or closed - refresh and try again"); }
}

const NO_PRICE_MESSAGE = "No live price for this symbol right now (market closed or feed reconnecting) - try again shortly";

// Optional Idempotency-Key header -> orders.client_order_id
function getClientOrderId(header: string | undefined) {
  const key = header?.trim();
  return key ? key.slice(0, 128) : null;
}

function findOrderByClientOrderId(userId: string, clientOrderId: string) {
  return db.select().from(orders)
    .where(and(eq(orders.userId, userId), eq(orders.clientOrderId, clientOrderId)))
    .then(res => res[0]);
}

function findUserOrder(userId: string, orderId: string) {
  return db.select().from(orders)
    .where(and(eq(orders.id, orderId), eq(orders.userId, userId)))
    .then(res => res[0]);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

orderRouter.use("/*",
  jwt({ secret: config.jwtSecret , alg: "HS256",}),
)

orderRouter.use("/*", async (c, next) => {
  const payload = c.get("jwtPayload");
  if (!payload?.id) return c.json({ message: "Unauthorized" }, HttpStatusCode.Unauthorized);
  const userId = payload.id;

  // A malformed :id would otherwise reach Postgres as an invalid uuid (500)
  const id = c.req.path.split("/").pop() ?? "";
  if (/\/order\/(exit|edit|order)\//.test(c.req.path) && !UUID.test(id))
    return c.json({ message: "Order not found" }, HttpStatusCode.NotFound);

  const wallet = await getOrCreateWallet(userId);
  c.set("userId", userId);
  c.set("walletId", wallet.id);
  c.set("walletBalance", wallet.balance);
  await next();
})

/// Get all orders, newest first
orderRouter.get("/all", async (c) => {
  const userId = c.get("userId");
  const walletId = c.get("walletId");
  const balance = c.get("walletBalance");

  const allOrders = await db.select().from(orders)
    .where(and(eq(orders.userId, userId), eq(orders.walletId, walletId)))
    .orderBy(desc(orders.createdAt));

  return c.json({ orders: allOrders, balance }, HttpStatusCode.Ok);
});


/// Market Order
orderRouter.post("/market", async (c) => {
  const userId = c.get("userId");
  const walletId = c.get("walletId");
  const balance = c.get("walletBalance");

  const parsed = MarketOrderRequestSchema.safeParse(await c.req.json());
  if (!parsed.success)
    return c.json(validationErrorBody(parsed.error, "Invalid order request"), HttpStatusCode.BadRequest);
  const { symbol, side, lotSize, stopLoss, takeProfit } = parsed.data;

  // Retry / double-submit with the same key -> return the existing order
  const clientOrderId = getClientOrderId(c.req.header("Idempotency-Key"));
  if (clientOrderId) {
    const existing = await findOrderByClientOrderId(userId, clientOrderId);
    if (existing)
      return c.json({ message: "Market order already placed", order: existing }, HttpStatusCode.Ok);
  }

  // Make sure prices start flowing even if nobody is watching this symbol yet
  subscribeSymbol(symbol);
  const price = getFresh(symbol);
  if (!price)
    return c.json({ message: NO_PRICE_MESSAGE }, HttpStatusCode.ServiceUnavailable);

  const levelError = validateExitLevels(side, price, stopLoss, takeProfit);
  if (levelError)
    return c.json({ message: levelError }, HttpStatusCode.BadRequest);

  const requiredMargin = (price * lotSize) / LEVERAGE;

  try {
    const orderId = await db.transaction(async (tx) => {
      // Atomic conditional debit: only succeeds if the balance still covers the
      // margin at write time, so concurrent orders can't overdraw the wallet
      const [debited] = await tx.update(wallets)
        .set({ balance: sql`${wallets.balance} - ${requiredMargin}` })
        .where(and(eq(wallets.id, walletId), gte(wallets.balance, requiredMargin.toString())))
        .returning({ balance: wallets.balance });
      if (!debited) throw new InsufficientBalanceError();

      const [insertedOrder] = await tx.insert(orders).values({
        userId,
        walletId,
        symbol,
        side,
        status: "open",
        orderType: "market",
        entryPrice: price.toString(),
        exitPrice: null,
        lotSize: lotSize.toString(),
        marginUsed: requiredMargin.toString(),
        stopLoss: stopLoss?.toString(),
        takeProfit: takeProfit?.toString(),
        clientOrderId,
        createdAt: new Date(),
      }).returning({ id: orders.id });
      if (!insertedOrder) throw new Error("Order insertion failed");

      const balanceAfter = Number(debited.balance);
      await tx.insert(wallet_transactions).values({
        walletId,
        type: "trade_margin_lock",
        amount: requiredMargin.toString(),
        balanceBefore: (balanceAfter + requiredMargin).toString(),
        balanceAfter: balanceAfter.toString(),
        referenceId: insertedOrder.id,
      });
      return insertedOrder.id;
    });

    // After commit: a Redis hiccup must not undo (or fail) a placed order
    await bestEffort("register SL/TP", () => addOrderTriggers({
      id: orderId, symbol, side, status: "open", stopLoss, takeProfit,
    }));

    return c.json({ message: "Market order placed", orderId, entryPrice: price }, HttpStatusCode.Created);
  } catch (e) {
    if (e instanceof InsufficientBalanceError) {
      return c.json({ message: "Insufficient balance", balance, requiredMargin },
        HttpStatusCode.UnprocessableEntity);
    }
    // Concurrent request with the same key won the insert -> return that order
    if (clientOrderId && isUniqueViolation(e)) {
      const existing = await findOrderByClientOrderId(userId, clientOrderId);
      if (existing)
        return c.json({ message: "Market order already placed", order: existing }, HttpStatusCode.Ok);
    }
    console.error("[Orders] Market order failed:", e);
    return c.json({ message: "Couldn't place the order - please try again" }, HttpStatusCode.ServerError);
  }
});

/// Close an open position at the current price
orderRouter.put("/exit/:id", async (c) => {
  const userId = c.get("userId");
  const walletId = c.get("walletId");
  const orderId = c.req.param("id");

  const order = await findUserOrder(userId, orderId);
  if (!order) return c.json({ message: "Order not found" }, HttpStatusCode.NotFound);
  if (order.status !== "open")
    return c.json({ message: "Only open positions can be closed" }, HttpStatusCode.Conflict);

  subscribeSymbol(order.symbol);
  const price = getFresh(order.symbol);
  if (!price)
    return c.json({ message: NO_PRICE_MESSAGE }, HttpStatusCode.ServiceUnavailable);

  const entry = Number(order.entryPrice);
  const qty = Number(order.lotSize);
  const pnl = order.side === "buy" ? (price - entry) * qty : (entry - price) * qty;
  const releaseAmount = Number(order.marginUsed) + pnl;

  try {
    await db.transaction(async (tx) => {
      const closedOrder = await tx.update(orders)
        .set({ status: "closed", exitPrice: price.toString(), pnl: pnl.toString(), closedAt: new Date() })
        .where(and(eq(orders.id, orderId), eq(orders.userId, userId), eq(orders.status, "open")))
        .returning({ id: orders.id });

      // 0 rows = SL/TP closed it a moment ago -> don't credit twice
      if (closedOrder.length === 0) throw new OrderStateChangedError();

      // Atomic credit so a concurrent wallet write can't be lost
      const [credited] = await tx.update(wallets)
        .set({ balance: sql`${wallets.balance} + ${releaseAmount}` })
        .where(eq(wallets.id, walletId))
        .returning({ balance: wallets.balance });
      if (!credited) throw new Error("Wallet not found");

      const balanceAfter = Number(credited.balance);
      await tx.insert(wallet_transactions).values({
        walletId,
        type: "trade_close",
        amount: releaseAmount.toString(),
        balanceBefore: (balanceAfter - releaseAmount).toString(),
        balanceAfter: balanceAfter.toString(),
        referenceId: orderId,
      });
    });
  } catch (e) {
    if (e instanceof OrderStateChangedError)
      return c.json({ message: e.message }, HttpStatusCode.Conflict);
    console.error("[Orders] Close failed:", e);
    return c.json({ message: "Couldn't close the position - please try again" }, HttpStatusCode.ServerError);
  }

  // Closed now: drop its SL/TP so priceWatcher doesn't try again (if this
  // fails, closePosition just finds the order already closed)
  await bestEffort("drop SL/TP", () => removeOrderTriggers(order));
  return c.json({ message: "Order closed", exitPrice: price, pnl }, HttpStatusCode.Ok);
});

// Limit Order
orderRouter.post("/limit", async (c) => {
  const userId = c.get("userId");
  const walletId = c.get("walletId");

  const parsed = LimitOrderRequestSchema.safeParse(await c.req.json());
  if (!parsed.success)
    return c.json(validationErrorBody(parsed.error, "Invalid order request"), HttpStatusCode.BadRequest);
  const { symbol, side, lotSize, triggerPrice, stopLoss, takeProfit } = parsed.data;

  // Retry / double-submit with the same key -> return the existing order
  const clientOrderId = getClientOrderId(c.req.header("Idempotency-Key"));
  if (clientOrderId) {
    const existing = await findOrderByClientOrderId(userId, clientOrderId);
    if (existing)
      return c.json({ message: "Limit order already filed", order: existing }, HttpStatusCode.Ok);
  }

  // The symbol must be streaming for the order to ever fill
  subscribeSymbol(symbol);
  if (!get(symbol))
    return c.json({ message: NO_PRICE_MESSAGE }, HttpStatusCode.ServiceUnavailable);

  try {
    const [insertedOrder] = await db.insert(orders).values({
      userId,
      walletId,
      symbol,
      side,
      status: "pending",
      orderType: "limit",
      triggerPrice: triggerPrice.toString(),
      entryPrice: null,
      lotSize: lotSize.toString(),
      marginUsed: null,
      openedAt: null,
      stopLoss: stopLoss?.toString() ?? null,
      takeProfit: takeProfit?.toString() ?? null,
      clientOrderId,
      createdAt: new Date(),
    }).returning({ id: orders.id });
    if (!insertedOrder) throw new Error("Limit order creation failed");

    // SL/TP stay in Postgres only until the order fills - openPosition
    // registers them in Redis then, so they can't fire while still pending
    await bestEffort("register limit trigger", () => addOrderTriggers({
      id: insertedOrder.id, symbol, side, status: "pending", triggerPrice,
    }));
    return c.json({ message: "Limit order filed", orderId: insertedOrder.id }, HttpStatusCode.Created);
  } catch (e) {
    // Concurrent request with the same key won the insert -> return that order
    if (clientOrderId && isUniqueViolation(e)) {
      const existing = await findOrderByClientOrderId(userId, clientOrderId);
      if (existing)
        return c.json({ message: "Limit order already filed", order: existing }, HttpStatusCode.Ok);
    }
    console.error("[Orders] Limit order failed:", e);
    return c.json({ message: "Couldn't place the limit order - please try again" }, HttpStatusCode.ServerError);
  }
})

// Set/replace Stop Loss and Take Profit, or move a pending order's trigger
orderRouter.put("/edit/:id", async (c) => {
  const userId = c.get("userId");
  const orderId = c.req.param("id");

  const order = await findUserOrder(userId, orderId);
  if (!order) return c.json({ message: "Order not found" }, HttpStatusCode.NotFound);
  if (order.status !== "open" && order.status !== "pending")
    return c.json({ message: "Only open or pending orders can be edited" }, HttpStatusCode.Conflict);

  const parsed = EditOrderSchema.safeParse(await c.req.json());
  if (!parsed.success)
    return c.json(validationErrorBody(parsed.error, "Invalid input"), HttpStatusCode.BadRequest);

  const stopLoss = parsed.data.stopLoss ?? null;
  const takeProfit = parsed.data.takeProfit ?? null;
  if (parsed.data.triggerPrice !== undefined && order.status !== "pending")
    return c.json({ message: "Only a pending order's trigger price can be changed" }, HttpStatusCode.BadRequest);
  const triggerPrice = parsed.data.triggerPrice ?? (order.triggerPrice === null ? null : Number(order.triggerPrice));

  // Open position: levels relative to where the market is now (falls back to
  // entry if there's no live price). Pending: relative to where it will fill.
  const levelError = order.status === "open"
    ? validateExitLevels(order.side, getFresh(order.symbol) ?? Number(order.entryPrice), stopLoss, takeProfit)
    : validateExitLevels(order.side, triggerPrice ?? 0, stopLoss, takeProfit, "the trigger price");
  if (levelError) return c.json({ message: levelError }, HttpStatusCode.BadRequest);

  // Only update if the order is still in the status we validated against
  const [updated] = await db.update(orders)
    .set({
      stopLoss: stopLoss?.toString() ?? null,
      takeProfit: takeProfit?.toString() ?? null,
      triggerPrice: triggerPrice?.toString() ?? null,
    })
    .where(and(eq(orders.id, orderId), eq(orders.userId, userId), eq(orders.status, order.status)))
    .returning();
  if (!updated) return c.json({ message: new OrderStateChangedError().message }, HttpStatusCode.Conflict);

  await bestEffort("sync edited triggers", () => syncOrderTriggers(updated));
  return c.json({ message: "Order edited successfully", order: updated }, HttpStatusCode.Ok);
});

// Cancel a pending order
orderRouter.delete("/order/:id", async (c) => {
  const userId = c.get("userId");
  const orderId = c.req.param("id");

  const order = await findUserOrder(userId, orderId);
  if (!order) return c.json({ message: "Order not found" }, HttpStatusCode.NotFound);
  if (order.status !== "pending")
    return c.json({ message: "Only pending orders can be cancelled" }, HttpStatusCode.Conflict);

  // Only delete while still pending - it may have filled a moment ago
  const deleted = await db.delete(orders)
    .where(and(eq(orders.id, orderId), eq(orders.userId, userId), eq(orders.status, "pending")))
    .returning({ id: orders.id });
  if (deleted.length === 0)
    return c.json({ message: new OrderStateChangedError().message }, HttpStatusCode.Conflict);

  await bestEffort("drop limit trigger", () => removeOrderTriggers(order));
  return c.json({ message: "Order deleted" }, HttpStatusCode.Ok);
});

orderRouter.get("/:id", async (c) => {
  const userId = c.get("userId");
  const orderId = c.req.param("id");
  if (!UUID.test(orderId)) return c.json({ message: "Order not found" }, HttpStatusCode.NotFound);

  const order = await findUserOrder(userId, orderId);
  if (!order) return c.json({ message: "Order not found" }, HttpStatusCode.NotFound);
  return c.json(order, HttpStatusCode.Ok);
});

export default orderRouter
