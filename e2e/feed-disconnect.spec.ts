import { expect, test, type WebSocketRoute } from "@playwright/test"
import { mockApi, SYMBOL } from "./mockApi"

const isPriceSocket = (url: URL) => !url.pathname.startsWith("/_next")
const trade = (p: number) => JSON.stringify({ type: "trade", data: [{ s: SYMBOL, p, t: Date.now(), v: 1 }] })

test("a dropped feed pauses market orders, then recovers and backfills the chart", async ({ page }) => {
  await mockApi(page, [])
  const sockets: WebSocketRoute[] = []
  await page.routeWebSocket(isPriceSocket, (ws) => { sockets.push(ws) })
  let candleFetches = 0
  page.on("request", (r) => { if (r.url().includes("/api/v1/candles/")) candleFetches++ })

  await page.goto("/dashboard")
  const buy = page.getByRole("button", { name: "Buy", exact: true })
  const status = page.getByTestId("feed-status")
  await expect.poll(() => sockets.length).toBe(1)
  sockets[0].send(trade(67000))
  await expect(status).toHaveText("Live")
  await expect(buy).toBeEnabled()
  const fetchesBefore = candleFetches

  sockets[0].close()
  await expect(status).toHaveText("Reconnecting…")
  await expect(page.getByRole("status").filter({ hasText: "Live prices paused" })).toBeVisible()
  await expect(buy).toBeDisabled()

  // Pending orders don't use the live price, so they stay available
  const panel = page.locator("main > div").nth(2)
  await panel.getByRole("button", { name: "Pending", exact: true }).click()
  await expect(buy).toBeEnabled()
  await panel.getByRole("button", { name: "Market", exact: true }).click()
  await expect(buy).toBeDisabled()

  await expect.poll(() => sockets.length, { timeout: 10_000 }).toBe(2)
  await expect(status).toHaveText("Live")
  await expect(buy).toBeEnabled()
  await expect(page.getByText("Live prices paused")).toBeHidden()
  await expect.poll(() => candleFetches).toBeGreaterThan(fetchesBefore)
})

test("the server's upstream status shows as delayed market data", async ({ page }) => {
  await mockApi(page, [])
  let socket: WebSocketRoute | undefined
  await page.routeWebSocket(isPriceSocket, (ws) => { socket = ws })
  await page.goto("/dashboard")
  const buy = page.getByRole("button", { name: "Buy", exact: true })
  const status = page.getByTestId("feed-status")
  await expect.poll(() => !!socket).toBe(true)
  socket!.send(trade(67000))
  await expect(buy).toBeEnabled()

  socket!.send(JSON.stringify({ type: "heartbeat", upstream: false, t: Date.now() }))
  await expect(status).toHaveText("Market data delayed")
  await expect(page.getByText("Market data delayed - market orders paused")).toBeVisible()
  await expect(buy).toBeDisabled()

  socket!.send(JSON.stringify({ type: "heartbeat", upstream: true, t: Date.now() }))
  await expect(status).toHaveText("Live")
  await expect(buy).toBeEnabled()
})

test("a silent socket is replaced once heartbeats stop", async ({ page }) => {
  await page.clock.install()
  await mockApi(page, [])
  const sockets: WebSocketRoute[] = []
  await page.routeWebSocket(isPriceSocket, (ws) => { sockets.push(ws) }) // never sends anything
  await page.goto("/dashboard")
  await expect.poll(() => sockets.length).toBe(1)

  await page.clock.runFor(30_000) // under the 40s timeout: still the same socket
  expect(sockets).toHaveLength(1)
  await page.clock.runFor(20_000) // past it: dropped and replaced
  await page.clock.runFor(2_000)
  await expect.poll(() => sockets.length).toBe(2)
})
