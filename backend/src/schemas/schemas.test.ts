import { describe, expect, test } from "bun:test";
import { UserSigninSchema, UserSignupSchema } from "./user_schema";
import { EditOrderSchema, LimitOrderRequestSchema, MarketOrderRequestSchema } from "./market_order";

describe("signup", () => {
  const valid = { name: "Ada", email: "Ada.Lovelace.Long@Example.com", password: "Str0ng!pass" };

  test("accepts normal-length emails and normalises them", () => {
    const parsed = UserSignupSchema.parse(valid);
    expect(parsed.email).toBe("ada.lovelace.long@example.com");
  });

  test("rejects weak passwords with a readable message", () => {
    const r = UserSignupSchema.safeParse({ ...valid, password: "password" });
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]?.message).toMatch(/uppercase/);
  });

  test("login only needs a non-empty password", () => {
    expect(UserSigninSchema.safeParse({ email: "a@b.co", password: "x" }).success).toBe(true);
    expect(UserSigninSchema.safeParse({ email: "a@b.co", password: "" }).success).toBe(false);
  });
});

describe("orders", () => {
  test("AAPL is tradable", () => {
    expect(MarketOrderRequestSchema.safeParse({ symbol: "AAPL", side: "buy", lotSize: 1 }).success).toBe(true);
  });

  test("lot size: 0.01 to 100, at most 2 decimals", () => {
    const lot = (lotSize: number) =>
      MarketOrderRequestSchema.safeParse({ symbol: "AAPL", side: "buy", lotSize }).success;
    expect(lot(0.01)).toBe(true);
    expect(lot(0.29)).toBe(true); // float-unfriendly but valid
    expect(lot(0.001)).toBe(false);
    expect(lot(1.234)).toBe(false);
    expect(lot(101)).toBe(false);
  });

  test("limit SL/TP are checked against the trigger", () => {
    const base = { symbol: "BINANCE:DOGEUSDT", side: "buy", lotSize: 1, triggerPrice: 0.18 } as const;
    expect(LimitOrderRequestSchema.safeParse({ ...base, stopLoss: 0.17, takeProfit: 0.2 }).success).toBe(true);
    const bad = LimitOrderRequestSchema.safeParse({ ...base, stopLoss: 0.19 });
    expect(bad.error?.issues[0]?.message).toMatch(/below the trigger price/);
  });

  test("edit accepts trigger-only and explicit clears", () => {
    expect(EditOrderSchema.safeParse({ triggerPrice: 100 }).success).toBe(true);
    expect(EditOrderSchema.safeParse({ stopLoss: null, takeProfit: null }).success).toBe(true);
    expect(EditOrderSchema.safeParse({ stopLoss: -1 }).success).toBe(false);
  });
});
