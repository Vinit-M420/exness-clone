import type { ServerWebSocket, WebSocketHandler } from "bun";
import { AllSymbols } from "../../../data/allsymbols";
import { isUpstreamLive, startFinnhub, subscribeSymbol, type TradeMessage } from "./finnhub";
import type { CandleUpdate } from "../types/candleType";

// Real-time fan-out to browsers. Each client tells us which symbols it wants
// ({type: "subscribe" | "unsubscribe", symbol}); it only receives trades and
// candle updates for those.
//
// Every client also gets {type: "heartbeat", upstream} on connect and every
// HEARTBEAT_MS. Browsers can't see protocol-level pings, so this is how a
// client notices a silently dead connection (no heartbeat -> reconnect), and
// `upstream` tells it whether market data is actually flowing from Finnhub.

export type ClientData = { symbols: Set<string> };
type Client = ServerWebSocket<ClientData>;

const MAX_SYMBOLS_PER_CLIENT = 50;
const KNOWN_SYMBOLS = new Set<string>(AllSymbols);

export const HEARTBEAT_MS = 15_000;

const clients = new Set<Client>();
let heartbeatTimer: ReturnType<typeof setInterval> | null = null;

function heartbeatMessage() {
  return JSON.stringify({ type: "heartbeat", upstream: isUpstreamLive(), t: Date.now() });
}

function sendHeartbeats() {
  if (clients.size === 0) return;
  const msg = heartbeatMessage();
  for (const client of clients) client.send(msg);
}

export function newClientData(): ClientData {
  return { symbols: new Set() };
}

function wants(client: Client, symbol: string) {
  return client.data.symbols.has(symbol);
}

function broadcastTrades(msg: TradeMessage) {
  if (clients.size === 0) return;
  for (const client of clients) {
    const data = msg.data.filter((t) => wants(client, t.s));
    if (data.length > 0) client.send(JSON.stringify({ type: "trade", data }));
  }
}

function broadcastCandles(updates: CandleUpdate[]) {
  if (clients.size === 0) return;
  for (const update of updates) {
    const payload = JSON.stringify(update);
    for (const client of clients) {
      if (wants(client, update.symbol)) client.send(payload);
    }
  }
}

export function startPriceFeed() {
  startFinnhub(broadcastTrades, broadcastCandles);
  heartbeatTimer ??= setInterval(sendHeartbeats, HEARTBEAT_MS);
}

export const websocketHandlers: WebSocketHandler<ClientData> = {
  // Small control messages only
  maxPayloadLength: 4 * 1024,
  // A client that can't keep up (buffer > 1 MB) is dropped; it reconnects
  // and resubscribes instead of growing server memory without bound.
  backpressureLimit: 1024 * 1024,
  closeOnBackpressureLimit: true,
  // Protocol pings (browsers answer them automatically) drop clients that
  // vanished without closing - e.g. a laptop that went to sleep
  sendPings: true,
  idleTimeout: 60,

  open(ws) {
    clients.add(ws);
    ws.send(heartbeatMessage());
  },

  message(ws, message) {
    let parsed: { type?: unknown; symbol?: unknown };
    try {
      parsed = JSON.parse(String(message));
    } catch {
      return;
    }
    const { type, symbol } = parsed ?? {};
    if (typeof symbol !== "string" || !KNOWN_SYMBOLS.has(symbol)) return;

    if (type === "subscribe") {
      if (ws.data.symbols.size >= MAX_SYMBOLS_PER_CLIENT) return;
      ws.data.symbols.add(symbol);
      subscribeSymbol(symbol);
    } else if (type === "unsubscribe") {
      ws.data.symbols.delete(symbol);
    }
  },

  close(ws) {
    clients.delete(ws);
  },
};

export function closeAllClients() {
  if (heartbeatTimer) clearInterval(heartbeatTimer);
  heartbeatTimer = null;
  for (const client of clients) client.close(1001, "Server shutting down");
  clients.clear();
}
