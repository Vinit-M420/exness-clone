import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import { Ticker } from "@/types/tickerType";
import { getPriceFeed, type CandleMessage, type FeedStatus } from "@/lib/priceFeed";

// React bindings for the shared price feed (lib/priceFeed.ts). All of these
// share one WebSocket; symbols are streamed while at least one mounted
// component retains them.

/**
 * Live tickers for every streamed symbol. `symbols` are retained while the
 * component is mounted; `subscribe`/`unsubscribe` retain/release more
 * imperatively (released automatically on unmount).
 */
export function usePriceStore(symbols?: readonly string[]) {
  const feed = getPriceFeed();
  const tickers = useSyncExternalStore(feed.subscribeTickers, feed.getTickers, feed.getServerTickers);
  useRetain(symbols);

  const owned = useRef(new Map<string, () => void>());
  const subscribe = useCallback((symbol: string) => {
    if (!owned.current.has(symbol)) owned.current.set(symbol, getPriceFeed().retain(symbol));
  }, []);
  const unsubscribe = useCallback((symbol: string) => {
    owned.current.get(symbol)?.();
    owned.current.delete(symbol);
  }, []);
  useEffect(() => {
    const map = owned.current;
    return () => {
      map.forEach((release) => release());
      map.clear();
    };
  }, []);

  return { tickers, subscribe, unsubscribe };
}

/** Live ticker for one symbol; re-renders only when that symbol ticks. */
export function useTicker(symbol: string | null | undefined): Ticker | undefined {
  const feed = getPriceFeed();
  const ticker = useSyncExternalStore(
    feed.subscribeTickers,
    () => (symbol ? feed.getTickers()[symbol] : undefined),
    () => undefined
  );
  useRetain(symbol ? [symbol] : undefined);
  return ticker;
}

export function useFeedStatus(): FeedStatus {
  const feed = getPriceFeed();
  return useSyncExternalStore(feed.subscribeStatus, feed.getStatus, feed.getServerStatus);
}

/** Calls `onCandle` for each live candle update of `symbol`. */
export function useCandleStream(symbol: string | null | undefined, onCandle: (msg: CandleMessage) => void) {
  const handler = useRef(onCandle);
  useEffect(() => { handler.current = onCandle; });
  useEffect(() => {
    if (!symbol) return;
    const feed = getPriceFeed();
    const release = feed.retain(symbol);
    const off = feed.onCandle(symbol, (msg) => handler.current(msg));
    return () => {
      off();
      release();
    };
  }, [symbol]);
}

function useRetain(symbols?: readonly string[]) {
  const key = symbols?.filter(Boolean).join("|") ?? "";
  useEffect(() => {
    if (!key) return;
    const feed = getPriceFeed();
    const releases = key.split("|").map((s) => feed.retain(s));
    return () => releases.forEach((release) => release());
  }, [key]);
}
