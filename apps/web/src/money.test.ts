import { fromString } from "@dupl3/ledger"
import { expect, test } from "bun:test"
import { formatMoney } from "./money.ts"

test("formatMoney groups thousands, keeps every decimal and uses a true minus", () => {
  expect(formatMoney(fromString("0"))).toBe("0.00")
  expect(formatMoney(fromString("1234567.5"))).toBe("1,234,567.50")
  expect(formatMoney(fromString("-860.66"))).toBe("−860.66")
  expect(formatMoney(fromString("999999999999.9999"))).toBe("999,999,999,999.9999")
  expect(formatMoney(fromString("-0.0001"))).toBe("−0.0001")
})
