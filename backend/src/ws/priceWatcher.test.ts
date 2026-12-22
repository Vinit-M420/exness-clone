import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";

// Runs against a real Redis (REDIS_URL, default localhost:6379) using a
// throwaway symbol, with the DB-touching executors mocked out.
process.env.DATABASE_URL ??= "postgres://unused";
process.env.JWT_SECRET ??= "test-secret";

const opened: Array<{ id: string; side: string; price: number }> = [];
const closed: Array<{ id: string; reason: string; price: number }> = [];

mock.module("./openPosition", () => ({
  openPosition: async (id: string, _symbol: string, side: string, price: number) => {
    await Bun.sleep(5); // give overlapping scans a chance to race
    opened.push({ id, side, price });
  },
}));
mock.module("./closePosition", () => ({
  closePosition: async (id: string, _symbol: string, price: number, reason: string) => {
    await Bun.sleep(5);
    closed.push({ id, reason, price });
  },
}));

const { scan, priceWatcher } = await import("./priceWatcher");
const { redisClient } = await import("../redis/client");

const SYMBOL = `TEST:PW-${crypto.randomUUID()}`;
const keys = ["trigger", "sl", "tp"].flatMap((k) => [`${k}:${SYMBOL}:buy`, `${k}:${SYMBOL}:sell`]);

beforeEach(async () => {
  opened.length = 0;
  closed.length = 0;
  await Promise.all(keys.map((k) => redisClient.del(k)));
});

afterAll(async () => {
  await Promise.all(keys.map((k) => redisClient.del(k)));
  redisClient.close();
});

describe("limit triggers", () => {
  test("buy limit fills at/below trigger, sell limit at/above", async () => {
    await redisClient.zadd(`trigger:${SYMBOL}:buy`, 100, "buy-1");
    await redisClient.zadd(`trigger:${SYMBOL}:sell`, 110, "sell-1");

    await scan(SYMBOL, 105); // between the two: nothing fills
    expect(opened).toEqual([]);

    await scan(SYMBOL, 100);
    expect(opened).toEqual([{ id: "buy-1", side: "buy", price: 100 }]);

    await scan(SYMBOL, 111);
    expect(opened.map((o) => o.id)).toEqual(["buy-1", "sell-1"]);
    expect(await redisClient.zcard(`trigger:${SYMBOL}:buy`)).toBe(0);
    expect(await redisClient.zcard(`trigger:${SYMBOL}:sell`)).toBe(0);
  });

  test("concurrent scans fill an order exactly once", async () => {
    await redisClient.zadd(`trigger:${SYMBOL}:buy`, 100, "buy-1");
    await Promise.all([scan(SYMBOL, 99), scan(SYMBOL, 98), scan(SYMBOL, 97)]);
    expect(opened.map((o) => o.id)).toEqual(["buy-1"]);
  });
});

describe("stop loss / take profit", () => {
  test("buy SL below, buy TP above; closing removes the other level", async () => {
    await redisClient.zadd(`sl:${SYMBOL}:buy`, 90, "pos-1");
    await redisClient.zadd(`tp:${SYMBOL}:buy`, 120, "pos-1");

    await scan(SYMBOL, 100);
    expect(closed).toEqual([]);

    await scan(SYMBOL, 89);
    expect(closed).toEqual([{ id: "pos-1", reason: "stop_loss", price: 89 }]);
    // TP must be gone too, so a later spike can't close it a second time
    expect(await redisClient.zscore(`tp:${SYMBOL}:buy`, "pos-1")).toBeNull();
    await scan(SYMBOL, 130);
    expect(closed).toHaveLength(1);
  });

  test("sell SL above, sell TP below", async () => {
    await redisClient.zadd(`sl:${SYMBOL}:sell`, 110, "short-sl");
    await redisClient.zadd(`tp:${SYMBOL}:sell`, 80, "short-tp");

    await scan(SYMBOL, 111);
    await scan(SYMBOL, 79);
    expect(closed).toEqual([
      { id: "short-sl", reason: "stop_loss", price: 111 },
      { id: "short-tp", reason: "take_profit", price: 79 },
    ]);
  });
});

describe("priceWatcher", () => {
  test("a tick burst coalesces to the latest price and never double-processes", async () => {
    await redisClient.zadd(`sl:${SYMBOL}:buy`, 90, "pos-1");
    await redisClient.zadd(`trigger:${SYMBOL}:sell`, 105, "sell-1");

    const burst = [100, 101, 102, 103, 104, 106];
    await Promise.all(burst.map((p) => priceWatcher(SYMBOL, p)));
    // let the follow-up scan (at the latest price) finish
    for (let i = 0; i < 50 && opened.length === 0; i++) await Bun.sleep(10);

    expect(opened).toEqual([{ id: "sell-1", side: "sell", price: 106 }]);
    expect(closed).toEqual([]);
  });
});
