import { describe, expect, test } from "bun:test";
import { validateExitLevels } from "./orderLevels";

describe("validateExitLevels", () => {
  test("buy: SL below and TP above the reference", () => {
    expect(validateExitLevels("buy", 100, 90, 110)).toBeNull();
    expect(validateExitLevels("buy", 100, 100, undefined)).toMatch(/Stop loss must be below/);
    expect(validateExitLevels("buy", 100, undefined, 95)).toMatch(/Take profit must be above/);
  });

  test("sell: SL above and TP below the reference", () => {
    expect(validateExitLevels("sell", 100, 110, 90)).toBeNull();
    expect(validateExitLevels("sell", 100, 95, undefined)).toMatch(/Stop loss must be above/);
    expect(validateExitLevels("sell", 100, null, 105)).toMatch(/Take profit must be below/);
  });

  test("no levels is always valid; reference name shows in the message", () => {
    expect(validateExitLevels("buy", 100, null, null)).toBeNull();
    expect(validateExitLevels("buy", 100, 120, null, "the trigger price")).toContain("the trigger price");
  });
});
