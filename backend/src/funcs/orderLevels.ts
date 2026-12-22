// Stop loss / take profit must sit on the losing / winning side of a
// reference price: the current price for a live position (or a market order
// about to open), the trigger price for a pending limit order.
//   buy:  SL < reference < TP
//   sell: TP < reference < SL
export function validateExitLevels(
  side: string,
  reference: number,
  stopLoss: number | null | undefined,
  takeProfit: number | null | undefined,
  referenceName = "the current price"
): string | null {
  const hasSL = stopLoss !== null && stopLoss !== undefined;
  const hasTP = takeProfit !== null && takeProfit !== undefined;

  if (side === "buy") {
    if (hasSL && stopLoss >= reference) return `Stop loss must be below ${referenceName} for a buy`;
    if (hasTP && takeProfit <= reference) return `Take profit must be above ${referenceName} for a buy`;
  } else {
    if (hasSL && stopLoss <= reference) return `Stop loss must be above ${referenceName} for a sell`;
    if (hasTP && takeProfit >= reference) return `Take profit must be below ${referenceName} for a sell`;
  }
  return null;
}
