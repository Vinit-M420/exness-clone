import type { ServerWebSocket, WebSocketHandler } from "bun";
import { AllSymbols } from "../../../data/allsymbols";
import { startFinnhub, subscribeSymbol, type TradeMessage } from "./finnhub";
import type { CandleUpdate } from "../types/candleType";

// Real-time fan-out to browsers. Each client tells us which symbols it wants
// ({type: "subscribe" | "unsubscribe", symbol}); it only receives trades and
// candle updates for those.

export type ClientData = { symbols: Set<string> };
type Client = ServerWebSocket<ClientData>;

const MAX_SYMBOLS_PER_CLIENT = 50;
const KNOWN_SYMBOLS = new Set<string>(AllSymbols);

const clients = new Set<Client>();

export function newClientData(): ClientData {
  return { symbols: new Set() };
}

// Legacy behaviour kept for frontends that read prices without subscribing:
// a client that never subscribed gets everything.
function wants(client: Client, symbol: string) {
  return client.data.symbols.size === 0 || client.data.symbols.has(symbol);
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
}

export const websocketHandlers: WebSocketHandler<ClientData> = {
  // Small control messages only
  maxPayloadLength: 4 * 1024,
  // A client that can't keep up (buffer > 1 MB) is dropped; it reconnects
  // and resubscribes instead of growing server memory without bound.
  backpressureLimit: 1024 * 1024,
  closeOnBackpressureLimit: true,

  open(ws) {
    clients.add(ws);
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
  for (const client of clients) client.close(1001, "Server shutting down");
  clients.clear();
}
