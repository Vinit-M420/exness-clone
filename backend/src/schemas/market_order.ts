import { z } from "zod";
import { AllSymbols } from "../../../data/allsymbols";
import { validateExitLevels } from "../funcs/orderLevels";

export const SymbolEnum = z.enum(AllSymbols, { message: "Unknown symbol" });
export type Symbol = z.infer<typeof SymbolEnum>;

// lot_size is numeric(20, 2) in Postgres
const LotSize = z.number({ message: "Lot size must be a number" })
  .min(0.01, "Lot size must be at least 0.01")
  .max(100, "Lot size can be at most 100")
  .refine((v) => Math.abs(Math.round(v * 100) - v * 100) < 1e-6, "Lot size can have at most 2 decimals");

const Price = (name: string) => z.number({ message: `${name} must be a number` })
  .positive(`${name} must be greater than 0`)
  .finite();

export const MarketOrderRequestSchema = z.object({
  symbol: SymbolEnum,
  side: z.enum(["buy", "sell"], { message: "Side must be buy or sell" }),
  lotSize: LotSize,
  stopLoss: Price("Stop loss").optional(),
  takeProfit: Price("Take profit").optional(),
});

export const LimitOrderRequestSchema = z.object({
  symbol: SymbolEnum,
  side: z.enum(["buy", "sell"], { message: "Side must be buy or sell" }),
  lotSize: LotSize,
  triggerPrice: Price("Trigger price"),
  stopLoss: Price("Stop loss").optional(),
  takeProfit: Price("Take profit").optional(),
})
.superRefine((data, ctx) => {
  const error = validateExitLevels(data.side, data.triggerPrice, data.stopLoss, data.takeProfit, "the trigger price");
  if (error) ctx.addIssue({ code: "custom", message: error, path: ["stopLoss"] });
});

// PUT /order/edit/:id replaces SL/TP: a level that is omitted or null is
// cleared. triggerPrice (pending orders only) is left unchanged when omitted.
export const EditOrderSchema = z.object({
  stopLoss: Price("Stop loss").nullable().optional(),
  takeProfit: Price("Take profit").nullable().optional(),
  triggerPrice: Price("Trigger price").optional(),
});
