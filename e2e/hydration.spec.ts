import { expect, test, type Page } from "@playwright/test"
import { mockApi } from "./mockApi"

// React reports hydration mismatches as uncaught errors / console errors (in
// detail on the dev server, as minified #418/#423/#425 in production builds)
function collectHydrationErrors(page: Page) {
  const errors: string[] = []
  const isHydration = (t: string) => /hydrat|didn't match|#418|#423|#425/i.test(t)
  page.on("pageerror", (e) => { if (isHydration(e.message)) errors.push(e.message) })
  page.on("console", (m) => { if (m.type() === "error" && isHydration(m.text())) errors.push(m.text()) })
  return errors
}

for (const path of ["/", "/login", "/signup", "/dashboard"]) {
  test(`${path} hydrates without mismatches`, async ({ page }) => {
    const errors = collectHydrationErrors(page)
    await page.goto(path)
    await page.waitForLoadState("networkidle")
    expect(errors).toEqual([])
  })
}

test("dashboard hydrates for a returning user and restores their tabs", async ({ page }) => {
  const errors = collectHydrationErrors(page)
  await mockApi(page, [])
  // a returning user: logged in, with two saved tabs
  await page.addInitScript(() => {
    localStorage.setItem("openSymbols", JSON.stringify(["BINANCE:BTCUSDT", "BINANCE:ETHUSDT"]))
  })
  await page.goto("/dashboard")
  await page.waitForLoadState("networkidle")
  expect(errors).toEqual([])

  // both tabs back, the last one selected in the order panel, storage intact
  const nav = page.locator("nav")
  await expect(nav.getByRole("button", { name: "BTCUSDT" })).toBeVisible()
  await expect(nav.getByRole("button", { name: "ETHUSDT" })).toBeVisible()
  await expect(page.locator("main").getByText("BINANCE:ETHUSDT", { exact: true })).toBeVisible()
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("openSymbols")!)))
    .toEqual(["BINANCE:BTCUSDT", "BINANCE:ETHUSDT"])
})
