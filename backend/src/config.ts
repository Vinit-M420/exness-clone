import "dotenv/config";

// Central place for environment config. Required vars are checked once at
// boot so a misconfigured deploy fails immediately with a clear message,
// instead of on the first request (e.g. jwt() throws on an undefined secret).

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    console.error(`[config] Missing required environment variable ${name} - see backend/.env.example`);
    process.exit(1);
  }
  return value;
}

function port(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0 || value > 65535) {
    console.error(`[config] ${name} must be a port number, got "${raw}"`);
    process.exit(1);
  }
  return value;
}

export const config = {
  databaseUrl: required("DATABASE_URL"),
  jwtSecret: required("JWT_SECRET"),
  // Without it the API still serves, but there are no prices (orders get 503)
  finnhubApiKey: process.env.FINNHUB_API_KEY?.trim() ?? "",
  redisUrl: process.env.REDIS_URL?.trim() || "redis://localhost:6379",
  // HTTP API + WebSocket (at /ws). Most hosts inject PORT.
  port: port("PORT", 3002),
  // Extra WS-only listener kept for local dev / existing frontends that point
  // NEXT_PUBLIC_WS_API_BASE at ws://localhost:3001. Set WS_PORT=0 to disable.
  wsPort: port("WS_PORT", 3001),
  // Comma-separated list of allowed browser origins
  corsOrigins: (process.env.CORS_ORIGIN ?? "http://localhost:3000")
    .split(",")
    .map((o) => o.trim().replace(/\/$/, ""))
    .filter(Boolean),
  isProduction: process.env.NODE_ENV === "production",
};

if (!config.finnhubApiKey) {
  console.warn("[config] FINNHUB_API_KEY is not set - no live prices, market orders will be rejected");
}
