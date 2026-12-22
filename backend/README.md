# backend

Bun + Hono API, price WebSocket and order trigger engine. See the root
README for architecture and deployment.

```bash
bun install
cp .env.example .env     # fill in DATABASE_URL, JWT_SECRET, FINNHUB_API_KEY
bun run dev              # API + /ws on :3002, legacy WS on :3001
bun run test             # unit/integration tests (needs Redis on REDIS_URL)
bun run typecheck
bun run db:migrate       # apply drizzle/migrations to DATABASE_URL
```
