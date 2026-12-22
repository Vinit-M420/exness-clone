// Neon serverless driver over WebSockets (works with Neon; for a plain
// Postgres you'd swap this for drizzle-orm/node-postgres).
import { neonConfig, Pool } from '@neondatabase/serverless';
import { drizzle } from 'drizzle-orm/neon-serverless';
import * as schema from "./schema"
import ws from 'ws';
import { config } from "../config";

neonConfig.webSocketConstructor = ws;

export const pool = new Pool({ connectionString: config.databaseUrl });

// An idle client dropping (Neon scales to zero, network blips) emits 'error'
// on the pool - unhandled, that event would crash the whole process.
pool.on("error", (err: Error) => {
  console.error("[DB] Idle client error:", err.message);
});

export const db = drizzle(pool, { schema });
