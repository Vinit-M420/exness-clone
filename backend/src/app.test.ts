import { afterAll, describe, expect, test } from "bun:test";

// Request paths that are answered before any DB query (validation, auth).
process.env.DATABASE_URL ??= "postgres://unused";
process.env.JWT_SECRET ??= "test-secret";

const { default: app } = await import("./app");
const { redisClient } = await import("./redis/client");
afterAll(() => redisClient.close());

const post = (path: string, body: string) =>
  app.request(path, { method: "POST", headers: { "Content-Type": "application/json" }, body });

describe("API guards", () => {
  test("malformed JSON is a 400 JSON error, not a crash", async () => {
    const res = await post("/api/v1/auth/login", "{nope");
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ message: "Invalid JSON body" });
  });

  test("signup validates before touching the DB, with a readable message", async () => {
    const res = await post("/api/v1/auth/signup", JSON.stringify({ name: "A", email: "x", password: "y" }));
    expect(res.status).toBe(400);
    const body = (await res.json()) as { message: string; errors: Record<string, unknown> };
    expect(body.message).toMatch(/Name must be at least 2/);
    expect(body.errors.email).toBeDefined();
  });

  test("protected routes need a token", async () => {
    for (const path of ["/api/v1/order/all", "/api/v1/wallet/get", "/api/v1/user/watchlist"]) {
      const res = await app.request(path);
      expect(res.status).toBe(401);
    }
  });

  test("unknown routes are JSON 404s", async () => {
    const res = await app.request("/api/v1/nope");
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ message: "Not found" });
  });

  test("auth is rate limited per IP", async () => {
    const headers = { "Content-Type": "application/json", "X-Forwarded-For": "203.0.113.9" };
    let last = 0;
    for (let i = 0; i < 21; i++) {
      const res = await app.request("/api/v1/auth/login", { method: "POST", headers, body: "{}" });
      last = res.status;
    }
    expect(last).toBe(429);
  });
});
