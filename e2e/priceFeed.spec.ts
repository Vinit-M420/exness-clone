import { expect, test, type WebSocketRoute } from "@playwright/test"
import { mockApi, SYMBOL } from "./mockApi"

// Every socket except Next's dev-server HMR one
const isPriceSocket = (url: URL) => !url.pathname.startsWith("/_next")

// The dashboard shares ONE price WebSocket between the watchlist, order
// panel and chart. The server is mocked with routeWebSocket, so these run
// without a backend.

test("one shared socket streams the right symbols into every panel", async ({ page }) => {
  await mockApi(page, [])
  const sockets: WebSocketRoute[] = []
  const subscribed = new Set<string>()
  await page.routeWebSocket(isPriceSocket, (ws) => {
    sockets.push(ws)
    ws.onMessage((raw) => {
      const msg = JSON.parse(String(raw))
      if (msg.type === "subscribe") subscribed.add(msg.symbol)
      if (msg.type === "unsubscribe") subscribed.delete(msg.symbol)
    })
  })

  await page.goto("/dashboard")
  await expect(page.getByRole("button", { name: "Buy", exact: true })).toBeVisible()
  await expect.poll(() => subscribed.has(SYMBOL)).toBe(true)

  // A trade reaches the order panel and the watchlist row
  sockets[0].send(JSON.stringify({ type: "trade", data: [{ s: SYMBOL, p: 67123.45, t: Date.now(), v: 1 }] }))
  const panel = page.locator("main > div").nth(2)
  await expect(panel.getByText(/^671[0-3]\d\.\d\d$/).first()).toBeVisible()
  const row = page.locator("main table tbody tr").first()
  await expect(row.getByText(/^671[0-3]\d\.\d\d$/).first()).toBeVisible()

  // Still exactly one socket after everything mounted and ticked
  await page.waitForTimeout(500)
  expect(sockets).toHaveLength(1)
})

test("reconnects and resubscribes after the server drops", async ({ page }) => {
  await mockApi(page, [])
  const connections: Array<Set<string>> = []
  await page.routeWebSocket(isPriceSocket, (ws) => {
    const subs = new Set<string>()
    connections.push(subs)
    ws.onMessage((raw) => {
      const msg = JSON.parse(String(raw))
      if (msg.type === "subscribe") subs.add(msg.symbol)
    })
    // drop the first connection once it has subscribed
    if (connections.length === 1) setTimeout(() => ws.close(), 1500)
  })

  await page.goto("/dashboard")
  await expect.poll(() => connections.length, { timeout: 10_000 }).toBe(2)
  await expect.poll(() => connections[1].has(SYMBOL)).toBe(true)
})
