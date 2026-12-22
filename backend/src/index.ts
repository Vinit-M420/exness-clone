import { config } from "./config";
import app from "./app";
import { pool } from "./db";
import { redisClient } from "./redis/client";
import { startTriggerReconciler } from "./redis/rebuildTriggers";
import { closeFinnhub } from "./ws/finnhub";
import { closeAllClients, newClientData, startPriceFeed, websocketHandlers } from "./ws/priceServer";

// Log instead of dying on a stray async error - one bad request or tick must
// not take the trading engine down for everyone.
process.on("unhandledRejection", (reason) => console.error("[Process] Unhandled rejection:", reason));
process.on("uncaughtException", (error) => console.error("[Process] Uncaught exception:", error));

// One port for everything: REST under /api/v1, health at /health, and the
// price WebSocket at /ws (most hosts expose a single $PORT).
const server = Bun.serve({
  port: config.port,
  fetch(req, server) {
    if (new URL(req.url).pathname === "/ws") {
      if (server.upgrade(req, { data: newClientData() })) return;
      return new Response("Expected a WebSocket upgrade", { status: 426 });
    }
    return app.fetch(req, { ip: server.requestIP(req) });
  },
  websocket: websocketHandlers,
});
console.log(`🚀 API on http://localhost:${server.port} (WebSocket at /ws)`);

// Legacy WS-only listener (any path) for setups pointing at ws://host:3001
const wsServer = config.wsPort && config.wsPort !== config.port
  ? Bun.serve({
      port: config.wsPort,
      fetch(req, server) {
        if (server.upgrade(req, { data: newClientData() })) return;
        return new Response("WS server running");
      },
      websocket: websocketHandlers,
    })
  : null;
if (wsServer) console.log(`🚀 WS server on ws://localhost:${wsServer.port}`);

startPriceFeed();
const stopReconciler = startTriggerReconciler();

let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[Process] ${signal} received, shutting down`);
  // Don't hang forever on a stuck connection
  setTimeout(() => process.exit(1), 10_000).unref();

  stopReconciler();
  closeFinnhub();
  closeAllClients();
  wsServer?.stop(true);
  await server.stop();
  try { await pool.end(); } catch { /* already closed */ }
  try { redisClient.close(); } catch { /* already closed */ }
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
