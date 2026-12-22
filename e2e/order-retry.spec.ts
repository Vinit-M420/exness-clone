import { expect, test } from "@playwright/test"
import { mockApi } from "./mockApi"

const toast = (page: import("@playwright/test").Page, title: string) =>
  page.locator("[data-sonner-toast]").filter({ hasText: title })

test("retrying an unconfirmed order reuses its idempotency key", async ({ page }) => {
  await mockApi(page, [])
  const keys: string[] = []
  const outcomes: Array<"drop" | "ok" | "reject"> = ["drop", "ok", "reject", "ok", "drop", "ok"]
  await page.route(/\/api\/v1\/order\/market/, (r) => {
    keys.push(r.request().headers()["idempotency-key"])
    const outcome = outcomes[keys.length - 1]
    if (outcome === "drop") return r.abort("connectionreset") // order may exist, response lost
    if (outcome === "reject")
      return r.fulfill({ status: 422, contentType: "application/json", body: '{"message":"Insufficient balance"}' })
    return r.fulfill({ status: 201, contentType: "application/json", body: '{"message":"Market order placed"}' })
  })
  await page.goto("/dashboard")
  const buy = page.getByRole("button", { name: "Buy", exact: true })
  const volume = page.getByLabel("Volume", { exact: true })

  // 1. response lost -> 2. retry of the same order sends the same key
  await buy.click()
  await expect(toast(page, "Order failed")).toContainText("check your open positions")
  await buy.click()
  await expect.poll(() => keys.length).toBe(2)
  expect(keys[1]).toBe(keys[0])

  // 3. after a confirmed order, the next click is a new order with a new key
  await buy.click()
  await expect.poll(() => keys.length).toBe(3)
  expect(keys[2]).not.toBe(keys[1])

  // 4. a definite rejection doesn't carry the key over either
  await buy.click()
  await expect.poll(() => keys.length).toBe(4)
  expect(keys[3]).not.toBe(keys[2])

  // 5. response lost, then the user changes the order -> it's a new order
  await buy.click()
  await expect.poll(() => keys.length).toBe(5)
  await expect(toast(page, "Order failed").first()).toBeVisible()
  await volume.fill("0.02")
  await buy.click()
  await expect.poll(() => keys.length).toBe(6)
  expect(keys[5]).not.toBe(keys[4])

  expect(keys.every((k) => /^[0-9a-f-]{36}$/.test(k))).toBe(true)
})
