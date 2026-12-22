import { config } from './config';
import { Hono, type Context, type Next } from 'hono';
import { cors } from "hono/cors";
import { secureHeaders } from "hono/secure-headers";
import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";
import { sql } from "drizzle-orm";
import userRouter from "./routes/user"
import walletRouter from './routes/wallets';
import symbolsRouter from './routes/symbols';
import authRouter from './routes/auth';
import orderRouter from './routes/orders';
import candlesRouter from './routes/candles';
import { db } from './db';
import { redisClient } from './redis/client';
import { isUpstreamLive } from './ws/finnhub';
import { HttpStatusCode } from './schemas/http_response';

const app = new Hono();

app.use("*", cors({
  origin: config.corsOrigins,
  allowMethods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
  allowHeaders: ["Content-Type", "Authorization", "Idempotency-Key"],
  maxAge: 600,
}));
app.use("*", secureHeaders());
app.use("/api/*", bodyLimit({
  maxSize: 64 * 1024,
  onError: (c) => c.json({ message: "Request body too large" }, 413),
}));

// Client IP: first X-Forwarded-For hop behind a proxy, else the socket address
function clientIp(c: Context) {
  const forwarded = c.req.header("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || c.req.header("x-real-ip") || (c.env as { ip?: { address?: string } })?.ip?.address || "unknown";
}

// Small in-memory fixed-window limiter (single instance) - slows down
// password guessing and signup spam on the auth routes.
function rateLimit(limit: number, windowMs: number) {
  const hits = new Map<string, { count: number; resetAt: number }>();
  setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of hits) if (entry.resetAt <= now) hits.delete(key);
  }, windowMs).unref();

  return async (c: Context, next: Next) => {
    const key = clientIp(c);
    const now = Date.now();
    const entry = hits.get(key);
    if (!entry || entry.resetAt <= now) {
      hits.set(key, { count: 1, resetAt: now + windowMs });
    } else if (++entry.count > limit) {
      c.header("Retry-After", String(Math.ceil((entry.resetAt - now) / 1000)));
      return c.json({ message: "Too many attempts, please wait a minute and try again" }, 429);
    }
    await next();
  };
}

app.get('/', (c) => c.text('Exness Clone API'));

// For uptime checks / platform health probes
app.get('/health', async (c) => {
  const withTimeout = <T,>(p: Promise<T>) =>
    Promise.race([p, new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timeout")), 3000))]);
  const [dbOk, redisOk] = await Promise.all([
    withTimeout(db.execute(sql`select 1`)).then(() => true, () => false),
    withTimeout(redisClient.ping()).then(() => true, () => false),
  ]);
  const ok = dbOk && redisOk;
  // priceFeed is informational: a Finnhub outage shouldn't make the platform
  // restart a healthy API
  return c.json({ status: ok ? "ok" : "degraded", db: dbOk, redis: redisOk, priceFeed: isUpstreamLive() },
    ok ? HttpStatusCode.Ok : HttpStatusCode.ServiceUnavailable);
});

app.use("/api/v1/auth/*", rateLimit(20, 60_000));
app.route("/api/v1/auth", authRouter);
app.route("/api/v1/user", userRouter);
app.route("/api/v1/wallet", walletRouter);
app.route("/api/v1/symbols", symbolsRouter);
app.route("/api/v1/order", orderRouter)
app.route("/api/v1/candles", candlesRouter);

app.notFound((c) => c.json({ message: "Not found" }, HttpStatusCode.NotFound));

// Last line of defence: every unhandled error becomes a JSON response, and
// internals (SQL, stack traces) stay in the server log.
app.onError((err, c) => {
  // jwt() and other middleware throw these with the right status (e.g. 401)
  if (err instanceof HTTPException) {
    return c.json({ message: err.message || "Request failed" }, err.status);
  }
  // c.req.json() on a malformed body
  if (err instanceof SyntaxError) {
    return c.json({ message: "Invalid JSON body" }, HttpStatusCode.BadRequest);
  }
  console.error(`[API] ${c.req.method} ${c.req.path} failed:`, err);
  return c.json({ message: "Internal server error" }, HttpStatusCode.ServerError);
});

export default app;
