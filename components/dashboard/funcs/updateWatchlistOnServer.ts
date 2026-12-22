import { SymbolType } from "@/types/symbolType";
import { apiFetch } from "@/lib/api";

// Persist the watchlist order. Callers decide how to surface failures.
export const updateWatchlistOnServer = async (list: SymbolType[]) => {
  const payload = list.map((item, index) => ({ symbol: item.symbol, orderIndex: index + 1 }));
  await apiFetch("/user/watchlist", { method: "PUT", body: payload });
};
