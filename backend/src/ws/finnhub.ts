import { set } from "./priceStore";
import { priceWatcher } from "./priceWatcher";
import { handleTrades } from "../handler/tradeHandler";
import type { CandleUpdate } from "../types/candleType";
import { config } from "../config";

const FINNHUB_WS_URL = "wss://ws.finnhub.io";
const MAX_RECONNECT_DELAY_MS = 30_000;

export type FinnhubTrade = { s: string; p: number; v: number; t: number };
export type TradeMessage = { type: "trade"; data: FinnhubTrade[] };

let finnhubSocket: WebSocket | null = null;
let reconnectDelay = 1000;
let started = false;

// Every symbol we want from Finnhub. Subscriptions are sticky (never dropped
// while the process runs): the set is bounded by the curated symbol list
// (data/allsymbols.ts, well under Finnhub's free-tier limit), and dropping a
// symbol that some open order or browser still needs would silently freeze
// its prices and its SL/TP/limit triggers.
const wanted = new Set<string>();

let onTrades: (msg: TradeMessage) => void = () => {};
let onCandles: (updates: CandleUpdate[]) => void = () => {};

export function startFinnhub(
  tradeListener: (msg: TradeMessage) => void,
  candleListener: (updates: CandleUpdate[]) => void
) {
  onTrades = tradeListener;
  onCandles = candleListener;
  if (started) return;
  started = true;
  if (!config.finnhubApiKey) return; // already warned in config
  connect();
}

function connect() {
  const socket = new WebSocket(`${FINNHUB_WS_URL}?token=${config.finnhubApiKey}`);
  finnhubSocket = socket;

  socket.onopen = () => {
    console.log(`[Finnhub] Connected, subscribing ${wanted.size} symbols`);
    reconnectDelay = 1000;
    // Fresh connection has no subscriptions - (re)send all of them
    for (const symbol of wanted) send(socket, "subscribe", symbol);
  };

  socket.onmessage = (event) => {
    let msg: { type?: string; data?: unknown; msg?: string };
    try {
      msg = JSON.parse(String(event.data));
    } catch {
      return; // not JSON - ignore
    }
    if (msg.type === "error") {
      console.error("[Finnhub] Error message:", msg.msg);
      return;
    }
    if (msg.type !== "trade" || !Array.isArray(msg.data) || msg.data.length === 0) return;

    const trades = (msg.data as FinnhubTrade[]).filter(
      (t) => typeof t?.s === "string" && Number.isFinite(t.p) && t.p > 0
    );
    if (trades.length > 0) void processTrades(trades);
  };

  socket.onclose = () => {
    if (finnhubSocket === socket) finnhubSocket = null;
    console.warn(`[Finnhub] Disconnected, reconnecting in ${reconnectDelay / 1000}s`);
    setTimeout(connect, reconnectDelay);
    reconnectDelay = Math.min(reconnectDelay * 2, MAX_RECONNECT_DELAY_MS);
  };

  socket.onerror = (err) => console.error("[Finnhub] Socket error:", (err as ErrorEvent).message ?? err);
}

async function processTrades(trades: FinnhubTrade[]) {
  // Latest price per symbol in this batch (a batch can mix symbols)
  const latest = new Map<string, number>();
  for (const t of trades) latest.set(t.s, t.p);
  for (const [symbol, price] of latest) set(symbol, price);

  try {
    onTrades({ type: "trade", data: trades });
  } catch (error) {
    console.error("[Finnhub] Trade broadcast failed:", error);
  }

  try {
    const candleUpdates = await handleTrades(trades);
    if (candleUpdates.length > 0) onCandles(candleUpdates);
  } catch (error) {
    console.error("[Finnhub] Candle update failed:", error);
  }

  for (const [symbol, price] of latest) priceWatcher(symbol, price);
}

function send(socket: WebSocket, type: "subscribe" | "unsubscribe", symbol: string) {
  // send() throws if the socket isn't open; the onopen handler covers that case
  if (socket.readyState !== WebSocket.OPEN) return;
  try {
    socket.send(JSON.stringify({ type, symbol }));
  } catch (error) {
    console.error(`[Finnhub] Failed to ${type} ${symbol}:`, error);
  }
}

// Safe to call any time, any number of times - never throws.
export function subscribeSymbol(symbol: string) {
  if (wanted.has(symbol)) return;
  wanted.add(symbol);
  if (finnhubSocket) send(finnhubSocket, "subscribe", symbol);
}

export function closeFinnhub() {
  started = false;
  const socket = finnhubSocket;
  finnhubSocket = null;
  if (socket) {
    socket.onclose = null;
    socket.close();
  }
}
