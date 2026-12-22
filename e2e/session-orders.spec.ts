import { expect, test } from "@playwright/test"
import { makeOrder, mockApi, SYMBOL } from "./mockApi"

const isPriceSocket = (url: URL) => !url.pathname.startsWith("/_next")
const jwtWithExp = (exp: number) =>
  `x.${Buffer.from(JSON.stringify({ id: "u1", exp })).toString("base64url")}.y`

test.describe("session", () => {
  test("logged-out visitors are sent to login", async ({ page }) => {
    await page.goto("/dashboard")
    await expect(page).toHaveURL(/\/login$/)
  })

  test("an expired token goes to login with a notice", async ({ page }) => {
    await mockApi(page, [])
    await page.addInitScript((t) => {
      if (location.pathname === "/dashboard") localStorage.setItem("token", t)
    }, jwtWithExp(1_000))
    await page.goto("/dashboard")
    await expect(page).toHaveURL(/\/login/)
    await expect(page.locator("[data-sonner-toast]").filter({ hasText: "Your session expired" })).toBeVisible()
    // the expired token was cleared (mockApi's init script re-adds its own)
    expect(await page.evaluate(() => localStorage.getItem("token"))).not.toContain("x.")
  })

  test("a 401 from the API ends the session", async ({ page }) => {
    await mockApi(page, [])
    await page.route(/\/api\/v1\/order\/all/, (r) =>
      r.fulfill({ status: 401, contentType: "application/json", body: '{"message":"Unauthorized"}' }))
    await page.goto("/dashboard")
    await expect(page).toHaveURL(/\/login/)
  })
})

test.describe("orders UI", () => {
  test("open positions show live P&L from the price feed", async ({ page }) => {
    await mockApi(page, [makeOrder({ entryPrice: 67000, lotSize: 0.5, side: "buy" })])
    let send: (p: number) => void = () => {}
    await page.routeWebSocket(isPriceSocket, (ws) => {
      send = (p) => ws.send(JSON.stringify({ type: "trade", data: [{ s: SYMBOL, p, t: Date.now(), v: 1 }] }))
    })
    await page.goto("/dashboard")
    await expect(page.locator("main table").last().getByText("BTCUSDT")).toBeVisible()

    send(67100) // +100 * 0.5 lots
    await expect(page.getByText("+$50.00").first()).toBeVisible()
    await expect(page.getByText("Unrealized P&L")).toBeVisible()
    send(66900)
    await expect(page.getByText("-$50.00").first()).toBeVisible()
  })

  test("editing SL/TP sends numbers, and pending orders can move their trigger", async ({ page }) => {
    const open = makeOrder({ entryPrice: 67000 })
    const pending = makeOrder({ status: "pending", orderType: "limit", triggerPrice: 66000, entryPrice: 0 })
    await mockApi(page, [open, pending])
    const bodies: unknown[] = []
    await page.route(/\/api\/v1\/order\/edit\//, (r) => {
      bodies.push(r.request().postDataJSON())
      return r.fulfill({ status: 200, contentType: "application/json", body: '{"message":"ok"}' })
    })
    await page.goto("/dashboard")

    const table = page.locator("main table").last()
    await table.getByText("BTCUSDT").first().click()
    const dialog = page.getByRole("dialog")
    await dialog.getByLabel("Stop Loss", { exact: true }).fill("66500.5")
    await page.getByRole("button", { name: "Update" }).click()
    await expect.poll(() => bodies.length).toBe(1)
    expect(bodies[0]).toEqual({ stopLoss: 66500.5, takeProfit: null })

    await page.getByRole("button", { name: "Pending" }).first().click()
    await table.getByText("BTCUSDT").first().click()
    await dialog.getByLabel("Trigger Price", { exact: true }).fill("65500")
    await page.getByRole("button", { name: "Update" }).click()
    await expect.poll(() => bodies.length).toBe(2)
    expect(bodies[1]).toEqual({ stopLoss: null, takeProfit: null, triggerPrice: 65500 })
  })

  test("invalid volume is caught before anything is sent", async ({ page }) => {
    const api = await mockApi(page, [])
    let posted = 0
    await page.route(/\/api\/v1\/order\/market/, (r) => { posted++; return r.fulfill({ status: 201, body: "{}" }) })
    await page.goto("/dashboard")
    await page.getByLabel("Volume", { exact: true }).fill("0.001")
    await expect(page.getByText("Minimum is 0.01 lots")).toBeVisible()
    await page.getByRole("button", { name: "Buy", exact: true }).click()
    await expect(page.locator("[data-sonner-toast]").filter({ hasText: "Check the order" })).toBeVisible()
    expect(posted).toBe(0)
    void api
  })
})
