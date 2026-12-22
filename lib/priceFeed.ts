import { Ticker } from "@/types/tickerType";
import { deriveAsk, deriveBid } from "@/components/dashboard/funcs/deriveAskBid";
import { deriveSignal } from "@/components/dashboard/funcs/deriveSignal";

// One WebSocket per browser tab, shared by every component that needs live
// prices or candles. Components retain the symbols they need (ref-counted),
// the server only streams those, and ticks are batched so a burst of trades
// becomes at most one React update per FLUSH_MS.

export type FeedStatus = "idle" | "connecting" | "open" | "reconnecting";
export type CandleMessage = {
  type: "candle";
  symbol: string;
  event: "new" | "update";
  candle: { time: number; open: number; high: number; low: number; close: number; volume: number };
};
type Trade = { s: string; p: number; t: number; v: number };
type Listener = () => void;

const FLUSH_MS = 100;
const IDLE_DISCONNECT_MS = 15_000;
const MAX_RECONNECT_DELAY_MS = 30_000;
const EMPTY: Record<string, Ticker> = Object.freeze({}) as Record<string, Ticker>;

class PriceFeed {
  private ws: WebSocket | null = null;
  private status: FeedStatus = "idle";
  private refs = new Map<string, number>();
  private tickers: Record<string, Ticker> = EMPTY;
  private pending = new Map<string, Trade>();
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectDelay = 1000;
  private tickerListeners = new Set<Listener>();
  private statusListeners = new Set<Listener>();
  private candleListeners = new Map<string, Set<(msg: CandleMessage) => void>>();

  // ---- subscriptions -------------------------------------------------------

  /** Start streaming `symbol`; call the returned function to stop. */
  retain(symbol: string): () => void {
    const count = this.refs.get(symbol) ?? 0;
    this.refs.set(symbol, count + 1);
    if (count === 0) this.send({ type: "subscribe", symbol });
    this.ensureConnected();

    let released = false;
    return () => {
      if (released) return;
      released = true;
      const left = (this.refs.get(symbol) ?? 1) - 1;
      if (left > 0) {
        this.refs.set(symbol, left);
        return;
      }
      this.refs.delete(symbol);
      this.send({ type: "unsubscribe", symbol });
      if (this.refs.size === 0) this.scheduleIdleDisconnect();
    };
  }

  onCandle(symbol: string, listener: (msg: CandleMessage) => void): () => void {
    let set = this.candleListeners.get(symbol);
    if (!set) this.candleListeners.set(symbol, (set = new Set()));
    set.add(listener);
    return () => {
      set.delete(listener);
      if (set.size === 0) this.candleListeners.delete(symbol);
    };
  }

  // ---- external-store API (useSyncExternalStore) --------------------------

  subscribeTickers = (listener: Listener) => {
    this.tickerListeners.add(listener);
    return () => { this.tickerListeners.delete(listener); };
  };
  getTickers = () => this.tickers;
  getServerTickers = () => EMPTY;

  subscribeStatus = (listener: Listener) => {
    this.statusListeners.add(listener);
    return () => { this.statusListeners.delete(listener); };
  };
  getStatus = () => this.status;
  getServerStatus = (): FeedStatus => "idle";

  // ---- connection ----------------------------------------------------------

  private setStatus(status: FeedStatus) {
    if (this.status === status) return;
    this.status = status;
    this.statusListeners.forEach((l) => l());
  }

  private ensureConnected() {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    if (this.ws || this.reconnectTimer || typeof window === "undefined") return;
    this.connect();
  }

  private connect() {
    this.reconnectTimer = null;
    const url = process.env.NEXT_PUBLIC_WS_API_BASE;
    if (!url) {
      console.error("NEXT_PUBLIC_WS_API_BASE is not set - live prices are disabled");
      return;
    }
    this.setStatus(this.status === "idle" ? "connecting" : "reconnecting");

    let ws: WebSocket;
    try {
      ws = new WebSocket(url);
    } catch (err) {
      console.error("Price feed: invalid WebSocket URL", err);
      return;
    }
    this.ws = ws;

    ws.onopen = () => {
      this.reconnectDelay = 1000;
      this.setStatus("open");
      // A fresh connection has no subscriptions server-side
      for (const symbol of this.refs.keys()) this.send({ type: "subscribe", symbol });
    };
    ws.onmessage = (event) => this.handleMessage(event);
    ws.onclose = () => {
      if (this.ws !== ws) return; // replaced or intentionally closed
      this.ws = null;
      if (this.refs.size === 0) {
        this.setStatus("idle");
        return;
      }
      this.setStatus("reconnecting");
      this.reconnectTimer = setTimeout(() => this.connect(), this.reconnectDelay);
      this.reconnectDelay = Math.min(this.reconnectDelay * 2, MAX_RECONNECT_DELAY_MS);
    };
    // onclose always follows onerror and handles the retry
    ws.onerror = () => {};
  }

  // Leaving the dashboard releases everything; keep the socket briefly in
  // case the user comes straight back, then let it go.
  private scheduleIdleDisconnect() {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (this.refs.size > 0) return;
      if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
      const ws = this.ws;
      this.ws = null;
      ws?.close();
      this.setStatus("idle");
    }, IDLE_DISCONNECT_MS);
  }

  private send(msg: { type: "subscribe" | "unsubscribe"; symbol: string }) {
    // Not open yet: onopen (re)sends every retained symbol
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  // ---- messages ------------------------------------------------------------

  private handleMessage(event: MessageEvent) {
    if (typeof event.data !== "string") return;
    let msg: { type?: string; data?: unknown; symbol?: string };
    try {
      msg = JSON.parse(event.data);
    } catch {
      return;
    }

    if (msg.type === "trade" && Array.isArray(msg.data)) {
      for (const trade of msg.data as Trade[]) {
        if (typeof trade?.s === "string" && Number.isFinite(trade.p)) this.pending.set(trade.s, trade);
      }
      if (!this.flushTimer) this.flushTimer = setTimeout(() => this.flush(), FLUSH_MS);
    } else if (msg.type === "candle" && typeof msg.symbol === "string") {
      this.candleListeners.get(msg.symbol)?.forEach((listener) => {
        try {
          listener(msg as CandleMessage);
        } catch (err) {
          console.error("Candle listener failed", err);
        }
      });
    }
  }

  private flush() {
    this.flushTimer = null;
    if (this.pending.size === 0) return;

    const next = { ...this.tickers };
    for (const [symbol, trade] of this.pending) {
      const previous = next[symbol];
      const signal = deriveSignal(previous?.price, trade.p);
      // EMA of recent tick direction (buy=1, sell=0) as a lightweight
      // stand-in for real order-book depth, which a trade feed doesn't have
      const prevRatio = previous?.buyRatio ?? 0.5;
      const alpha = 0.1;
      const buyRatio =
        signal === "buy" ? prevRatio * (1 - alpha) + alpha
        : signal === "sell" ? prevRatio * (1 - alpha)
        : prevRatio;

      next[symbol] = {
        symbol,
        price: trade.p,
        timestamp: trade.t,
        // keep showing the last direction instead of flickering to neutral
        signal: signal === "neutral" ? previous?.signal ?? "neutral" : signal,
        ask: deriveAsk(trade.p, symbol),
        bid: deriveBid(trade.p, symbol),
        buyRatio,
      };
    }
    this.pending.clear();
    this.tickers = next;
    this.tickerListeners.forEach((l) => l());
  }
}

let feed: PriceFeed | null = null;
export function getPriceFeed() {
  return (feed ??= new PriceFeed());
}
