# Project Overview

Exness Clone — a learning project simulating a CFD trading platform (market/limit orders, stop loss / take profit, real-time price feed from Finnhub). No real money or execution; not for production trading.

- **Frontend**: Next.js 16 (App Router) + React 19 + TypeScript, Tailwind CSS 4, shadcn/ui (`components/ui`), `lightweight-charts` for candles, `sonner` toasts.
- **Backend** (`backend/`): Bun + Hono API, Drizzle ORM over Postgres (Neon serverless driver), Redis (Bun's built-in `RedisClient`) as an order-trigger cache and candle store, Finnhub WebSocket as the market data source.
- **Package manager**: Bun (`bun.lock` at root and in `backend/`; no npm/yarn/pnpm lockfiles). Two independent projects in one repo — root (frontend) and `backend/` (API + WS + price engine) — each with its own `package.json`, run separately.
- **Runtime requirement**: Bun 1.3+ (backend, scripts); Node-compatible runtime for Next.js dev/build.

# Repository Structure

```
app/                      Next.js App Router pages (dashboard, login, signup, layout) + error.tsx / global-error.tsx
components/dashboard/     Trading UI: InstrumentsPanel, OrderPlacingPanel, OrdersTab, orderDetail (edit dialog), CandleChart
components/dashboard/funcs/   Pure helpers (deriveSignal, deriveAskBid + formatPrice, orderStatusToasts, SortableRow) + updateWatchlistOnServer
components/dashboard/hooks/   usePriceStoreHook.ts — React bindings for the shared price feed (usePriceStore, useTicker, useCandleStream, useFeedStatus)
components/ErrorBoundary.tsx  Per-panel crash containment used by app/dashboard/page.tsx
components/ui/            shadcn/ui primitives (new-york style, see components.json)
lib/api.ts                REST client: base URL, bearer token, JSON, timeout, 401 → back to /login
lib/priceFeed.ts          The ONE price WebSocket per tab: ref-counted subscriptions, batched ticks, candle fan-out, status
lib/utils.ts              `cn()` class-merge helper
types/                    Shared frontend TS interfaces (order, symbol, ticker)
data/                     Symbol lists (allsymbols, topsymbols), per-symbol spread — imported by both frontend and backend
e2e/                      Playwright UI tests (REST mocked via e2e/mockApi.ts, WebSocket mocked via routeWebSocket)

backend/src/index.ts       Entrypoint: one Bun.serve on PORT (REST + /health + WebSocket at /ws), legacy WS-only listener on WS_PORT, starts the price feed + trigger reconciler, graceful SIGTERM
backend/src/config.ts      All env config, validated at boot (fails fast on missing DATABASE_URL / JWT_SECRET)
backend/src/app.ts         Hono app: CORS (from CORS_ORIGIN), secure headers, body limit, auth rate limit, /health, JSON onError/notFound, route groups under /api/v1/*
backend/src/routes/        auth, user, wallets, symbols, orders, candles — one Hono router per resource
backend/src/db/            schema.ts (Drizzle schema), index.ts (`db` + `pool`, with pool error listener), wallets.ts (getOrCreateWallet, isUniqueViolation)
backend/src/redis/         client.ts (REDIS_URL), orderTriggers.ts (add/remove/sync an order's trigger/sl/tp keys, bestEffort), rebuildTriggers.ts (reconcile from Postgres on boot + every 60s)
backend/src/ws/            finnhub.ts (upstream WS, sticky subscriptions), priceServer.ts (browser WS handlers, per-client subscriptions), priceStore.ts (latest price + age), priceWatcher.ts (trigger/SL/TP engine), openPosition.ts, closePosition.ts
backend/src/funcs/orderLevels.ts   validateExitLevels — SL/TP side-of-price rule shared by all order routes
backend/src/schemas/       Zod request schemas, validation.ts (validationErrorBody), http_response.ts (HttpStatusCode)
backend/src/handler/tradeHandler.tsx   Trade → candle handler used by ws/finnhub.ts
backend/src/candles/       candleEngine.tsx, candleStore.tsx (Redis Lua upsert), aggregate.tsx (timeframe rollups)
backend/src/**/*.test.ts   bun:test suites (see Verification)
backend/drizzle/migrations/  Generated SQL migrations + snapshots (drizzle-kit)
backend/Dockerfile          Production image — build with the REPO ROOT as context (imports ../data)
backend/docker-compose.yml  Local Postgres + Adminer for dev
backend/test/               Ad-hoc manual scripts (print output; not part of `bun test src`)
```

# Development Commands

Run frontend and backend from their own directories; each needs its own `bun install`. Env templates: `.env.example` (frontend) and `backend/.env.example`.

**Frontend (repo root)**
- Install: `bun install`
- Dev server: `bun run dev` (port 3000); both projects together: `bun run dev:all`
- Build / start: `bun run build` / `bun run start`
- Lint: `bun run lint`
- Type check: `bunx tsc --noEmit`
- E2E tests: `bun run test:e2e` (Playwright; starts the dev server if needed; first run needs `bunx playwright install chromium`). Against a production build: `bun run build && bun run start -p 3100`, then `E2E_BASE_URL=http://localhost:3100 bunx playwright test`.
- Format: not configured

**Backend (`backend/`)**
- Install: `bun install`
- Dev server: `bun run dev` (API + `/ws` on 3002, legacy WS on 3001); from root: `bun run dev:backend`
- Start (prod): `bun run start`
- Tests: `bun run test` (= `bun test src`; needs Redis on `REDIS_URL`, uses throwaway keys; never touches Postgres). From root: `bun run test:backend`.
- Type check: `bun run typecheck`
- Migrations: `bun run db:generate` after schema changes, `bun run db:migrate` to apply (needs `DATABASE_URL`)
- Local Postgres: `docker compose up -d` (Note: the Neon serverless driver in `db/index.ts` only talks to Neon; a plain Postgres needs `drizzle-orm/node-postgres` instead.)

# Architecture

**Client/server boundary**: The Next.js frontend talks to one backend process:
1. REST under `/api/v1` (`NEXT_PUBLIC_API_BASE`) — always via `lib/api.ts` (`apiFetch`), which attaches the token, parses JSON, times out after 15s and turns any 401 into "clear token → `/login?expired=1`".
2. WebSocket (`NEXT_PUBLIC_WS_API_BASE`, production: `wss://<api>/ws`) — live trades and candle updates. **Exactly one socket per tab**, owned by `lib/priceFeed.ts`. Components never open sockets; they use the hooks in `usePriceStoreHook.ts`, which retain/release symbols (ref-counted). The client sends `{type: "subscribe"|"unsubscribe", symbol}`; the server only streams subscribed symbols to that client. Ticks are batched (≤10 React updates/s).
   - **Disconnections**: the server sends `{type: "heartbeat", upstream}` on connect and every 15s (`upstream` = Finnhub connected and talking). No message for 40s → the client treats the socket as dead and replaces it. Reconnects use jittered exponential backoff (1s→30s), and skip the wait on the browser `online` event or when the tab becomes visible. Feed status: `connecting | open | delayed (upstream down) | reconnecting | idle`.
   - While status isn't `open`, the order panel dims prices and **disables market orders** (pending orders stay available); the chart refetches candle history when live data resumes to fill the gap.

**Auth**: JWT (`hono/jwt`, HS256, `config.jwtSecret`), 2h expiry. Passwords hashed with `Bun.password` (bcrypt). Signup creates user + wallet + starter watchlist in one transaction and returns a token. Login returns one generic 401 for unknown email / wrong password. Emails are stored lower-cased and looked up case-insensitively. Token lives in `localStorage` (`token`); the dashboard redirects to `/login` when it's missing or its `exp` has passed. `/api/v1/auth/*` is rate limited (20/min/IP, in-memory).

**Wallets**: every user has exactly one (`wallets.user_id` unique). `getOrCreateWallet()` creates it on first use for older accounts — use it instead of assuming a wallet exists.

**Order/trading data flow**:
1. Frontend places market/limit orders via `POST /api/v1/order/{market,limit}` (Zod schemas in `schemas/market_order.ts`, `Idempotency-Key` header → `orders.client_order_id`).
2. Market orders need a **fresh** price (`priceStore.getFresh`, < 2 min old) or get 503. Margin = price × lots / 10 (leverage 10, also in `openPosition.ts` and the order panel).
3. Money-moving writes (order insert/update + `wallet_transactions` ledger row + wallet balance change) happen inside a single `db.transaction`, with conditional atomic balance updates — keep these atomic.
4. Pending/limit triggers, plus SL/TP for open orders, live **only in Redis** sorted sets `trigger:<symbol>:<side>`, `sl:<symbol>:<side>`, `tp:<symbol>:<side>` (score = price, member = order id). SL/TP are registered only once an order is **open**. Postgres is the source of truth; Redis is a derived cache:
   - Redis writes happen **after** the DB commit and are best-effort (`bestEffort()` in `redis/orderTriggers.ts`) — a Redis failure never fails/rolls back an order.
   - `startTriggerReconciler()` re-adds every pending/open order's keys from Postgres on boot and every 60s. That repairs Redis restarts, failed writes and executions that failed after being claimed. Re-adding is safe because executors only act on orders in the expected status.
   - Use `addOrderTriggers` / `removeOrderTriggers` / `syncOrderTriggers` rather than raw `zadd`/`zrem` when changing an order.
5. `ws/finnhub.ts` keeps the upstream Finnhub connection (jittered backoff reconnect, resubscribes everything on open, and a watchdog that replaces the socket after 90s of silence; `isUpstreamLive()` feeds the heartbeat and `/health`'s informational `priceFeed` flag). Subscriptions are **sticky** — `subscribeSymbol()` adds to a set that is never shrunk (bounded by `data/allsymbols.ts`); there is no unsubscribe upstream, so closing a position can't freeze prices for others. Order routes call `subscribeSymbol` for their symbol; `subscribeSymbol` never throws. Each trade batch updates `priceStore`, feeds `handleTrades` (candles) and calls `priceWatcher(symbol, price)` per symbol.
6. `priceWatcher.ts`: one scan per symbol at a time (ticks during a scan coalesce into one follow-up at the latest price). Each order is **claimed** by `ZREM` returning 1 before `openPosition`/`closePosition` runs, so it executes at most once; closing via SL also removes the TP (and vice versa). `priceWatcher` never rejects.
7. `ws/priceServer.ts` validates symbols against `AllSymbols`, caps 50 per client and 4 KB messages, and drops clients whose send buffer exceeds 1 MB (they reconnect).

**Orders API semantics**: `PUT /order/edit/:id` *replaces* SL/TP (omitted/null = cleared); `triggerPrice` only for pending orders (omitted = unchanged). SL/TP must be on the correct side of the current price (open) or the trigger (pending) — `validateExitLevels`. Edit/delete/close are status-guarded and return **409** if the order changed state concurrently. Validation 400s return `{message, errors}` via `validationErrorBody` (message = first readable problem; the UI shows it).

**Prices**: `orders` price columns are `numeric(28, 8)` (migration 0016) so sub-$1 symbols keep precision; money columns stay `numeric(20, 2)`. Frontend formats with `formatPrice` (2/4/6 decimals by magnitude) and shows bid/ask from `data/spread.ts` (display only; fills are at mid price).

**Candles**: `GET /api/v1/candles/:symbol?limit=&interval=` reads 1-minute candles from Redis (`candleStore.tsx`), rolled up on read (`aggregate.tsx`). `CandleChart.tsx` loads history over REST and applies live updates from `useCandleStream`.

**State management**: No global store — local `useState`/`useEffect`, lifted to `app/dashboard/page.tsx`. Orders and wallet are polled every 3s while the tab is visible (and refreshed on refocus) to pick up server-side fills/SL/TP; `diffOrders` turns status changes into toasts. Live prices come from the shared feed via `useSyncExternalStore`.

# Coding Conventions

- **Backend routers**: one Hono sub-router per resource under `backend/src/routes/`, mounted in `app.ts` under `/api/v1/<resource>`. Auth-gated routers apply `jwt({ secret: config.jwtSecret, alg: "HS256" })` on `"/*"`.
- **Config/env**: backend reads env only through `backend/src/config.ts` (add new vars there and to `backend/.env.example`). Frontend reads `NEXT_PUBLIC_*` (REST base in `lib/api.ts`, WS URL in `lib/priceFeed.ts`). No `dotenv` in frontend code.
- **Validation**: Zod schemas in `backend/src/schemas/`, `.safeParse()`, on failure `c.json(validationErrorBody(error), HttpStatusCode.BadRequest)`. Always use `HttpStatusCode`.
- **Error handling**: unexpected errors may simply throw — `app.onError` logs them and returns `{message: "Internal server error"}`. Never put raw error objects / DB errors in responses. Expected failures return `{message}` with a specific status (404, 409, 422, 503...).
- **DB access**: via the Drizzle `db` singleton and query builders (`eq`, `and`, ...). Use `sql` template fragments only where the builder can't express it (atomic increments, `lower(email)`).
- **Symbols**: canonical list in `data/allsymbols.ts` (shared via the `@/*` alias / relative `../../../data` imports in the backend). Extend that list; don't hardcode symbol strings elsewhere.
- **Path aliases**: root `@/*` → repo root. Frontend must not import backend runtime code (db, redis, config) — only types/constants.
- **Frontend**: client components marked `'use client'`. REST via `apiFetch`, prices via the feed hooks (never `new WebSocket`), user-facing results via `sonner` toasts (no `alert()`). UI primitives from `components/ui` + `cn()`. Form inputs need unique ids (`useId`) since the same input components appear in the panel and dialogs.
- **TypeScript**: `strict: true` in both projects. Backend mixes `.ts`/`.tsx` (e.g. `candles/*.tsx` have no JSX) — match the existing file's extension.
- **Tests**: backend `*.test.ts` next to the code (`bun:test`; mock DB-touching modules with `mock.module`, use unique Redis keys). UI behaviour in `e2e/*.spec.ts` with `mockApi` and `routeWebSocket` (filter out Next's `/_next` HMR socket).

# Feature Development Workflow

For any non-trivial change:
1. Inspect related code and existing patterns first.
2. Explain the planned files and approach before editing.
3. Make the smallest consistent change.
4. Add/update tests: backend `bun:test` for engine/validation logic, Playwright spec for UI behaviour.
5. Run the narrowest relevant checks first, then the full set (see Verification).
6. Report changed files and verification results.

# Safety and Boundaries

- Never expose, commit, or print secrets. `.env` / `backend/.env` are gitignored (`.env.example` files are tracked via `!.env.example`).
- Don't modify env files containing secrets unless asked; document new vars in the `.env.example` files.
- **Booting the backend against the real `DATABASE_URL` is not read-only**: the reconciler re-arms pending orders and the engine will fill/close any whose trigger the live price has crossed. For smoke tests, use an invalid `DATABASE_URL` (the API, `/ws` and Finnhub feed still work; DB calls fail harmlessly).
- No broad refactors unless requested. Don't add dependencies when existing ones (Zod, Drizzle, shadcn/ui, lightweight-charts, sonner) suffice.
- Don't change the `orders`/`wallets`/`wallet_transactions` schema or public API route shapes without calling out the impact — the engine depends on field names, the Redis key scheme and the pending→open→closed lifecycle. Schema changes need a generated migration (`bun run db:generate`) that someone must apply (`bun run db:migrate`).
- Run **one** backend instance: the trigger engine, Finnhub connection, price store and rate limiter are in-process.
- `backend/src/candles/tradeHandler.tsx` appears unused (the live one is `backend/src/handler/tradeHandler.tsx`) — confirm before deleting.

# Verification

- Frontend: `bun run lint`, `bunx tsc --noEmit`, `bun run test:e2e` (all green), and `bun run build` for anything touching routing/SSR.
- Backend: `bun run typecheck` and `bun run test` (from `backend/`).
- Smoke test the backend without touching data: `DATABASE_URL=postgres://nobody@127.0.0.1:1/x bun src/index.ts`, then `curl localhost:3002/health` (expect `degraded`, `redis: true`) and connect a WS client to `/ws`.
- Full-stack manual check (writes real data): Redis running + `backend/.env` + `bun run dev:all`, then sign up, place a market and a limit order, set SL/TP.
- Gaps: no automated test hits a real Postgres (order transactions, signup) — those are covered only by manual testing. No CI is configured.
