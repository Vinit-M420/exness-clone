import { expect, test } from "@playwright/test"
import { mockApi } from "./mockApi"

test("adding demo funds updates the balance", async ({ page }) => {
  await mockApi(page, [])
  let balance = 10000
  const bodies: unknown[] = []
  await page.route(/\/api\/v1\/wallet\/deposit/, (r) => {
    const body = r.request().postDataJSON() as { balance: number }
    bodies.push(body)
    balance += body.balance
    return r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ message: "ok", balance }) })
  })
  // the dashboard re-reads the wallet after a deposit
  await page.route(/\/api\/v1\/wallet\/get/, (r) =>
    r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ response: { balance: String(balance), currency: "USD" } }) }))

  await page.goto("/dashboard")
  const nav = page.locator("nav")
  await expect(nav.getByText("10000.00 USD")).toBeVisible()

  await nav.getByRole("button", { name: "Deposit" }).click()
  const dialog = page.getByRole("dialog")
  await expect(dialog.getByText("Add demo funds")).toBeVisible()
  await dialog.getByRole("button", { name: "$10,000", exact: true }).click()
  await dialog.getByRole("button", { name: /^Add \$10,000\.00$/ }).click()

  await expect(page.locator("[data-sonner-toast]").filter({ hasText: "Funds added" })).toBeVisible()
  await expect(dialog).toBeHidden()
  await expect(nav.getByText("20000.00 USD")).toBeVisible()
  expect(bodies).toEqual([{ balance: 10000 }])
  await page.screenshot({ path: "e2e-out/deposit.png" })
})

test("invalid amounts never reach the server; server errors are shown", async ({ page }) => {
  await mockApi(page, [])
  let calls = 0
  await page.route(/\/api\/v1\/wallet\/deposit/, (r) => {
    calls++
    return r.fulfill({ status: 400, contentType: "application/json", body: '{"message":"Deposit at most 1,000,000 at a time"}' })
  })
  await page.goto("/dashboard")
  await page.locator("nav").getByRole("button", { name: "Deposit" }).click()
  const dialog = page.getByRole("dialog")
  const input = dialog.getByLabel("Amount (USD)")

  await input.fill("2000000")
  await expect(dialog.getByText(/at most \$1,000,000\.00/)).toBeVisible()
  await input.fill("0")
  await expect(dialog.getByText("Enter an amount greater than 0")).toBeVisible()
  await input.press("Enter")
  expect(calls).toBe(0)

  await input.fill("500")
  await dialog.getByRole("button", { name: /^Add \$500\.00$/ }).click()
  await expect(page.locator("[data-sonner-toast]").filter({ hasText: "Couldn't add funds" })).toContainText("Deposit at most 1,000,000")
  await expect(dialog).toBeVisible() // stays open to fix and retry
  expect(calls).toBe(1)
})
