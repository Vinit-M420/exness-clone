import { afterAll, beforeAll, expect, test } from "bun:test";

process.env.DATABASE_URL ??= "postgres://unused";
process.env.JWT_SECRET ??= "test-secret";

const { newClientData, websocketHandlers } = await import("./priceServer");
const { redisClient } = await import("../redis/client");

// The real handlers on a throwaway port; Finnhub is never started here
let server: ReturnType<typeof Bun.serve>;
beforeAll(() => {
  server = Bun.serve({
    port: 0,
    fetch(req, srv) {
      if (srv.upgrade(req, { data: newClientData() })) return;
      return new Response("upgrade required", { status: 426 });
    },
    websocket: websocketHandlers,
  });
});
afterAll(() => {
  server.stop(true);
  redisClient.close();
});

function connect() {
  const ws = new WebSocket(`ws://localhost:${server.port}`);
  const messages: Array<Record<string, unknown>> = [];
  ws.onmessage = (e) => messages.push(JSON.parse(String(e.data)));
  return { ws, messages, opened: new Promise((r) => (ws.onopen = r)) };
}

test("a new client gets a heartbeat with upstream status straight away", async () => {
  const { ws, messages, opened } = connect();
  await opened;
  await Bun.sleep(50);
  expect(messages[0]).toMatchObject({ type: "heartbeat", upstream: false });
  expect(typeof messages[0]?.t).toBe("number");
  ws.close();
});

test("junk and unknown symbols don't break the connection", async () => {
  const { ws, opened } = connect();
  await opened;
  ws.send("not json");
  ws.send(JSON.stringify({ type: "subscribe", symbol: "EVIL" }));
  ws.send(JSON.stringify({ type: "subscribe" }));
  await Bun.sleep(50);
  expect(ws.readyState).toBe(WebSocket.OPEN);
  ws.close();
});
