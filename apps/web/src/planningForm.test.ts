import { expect, test } from "bun:test"
import { BigDecimal } from "effect"
import { parseDayOfMonth, parseLoanMonths, percentToRate, ratePercent } from "./planningForm.ts"

test("percentToRate shifts the decimal point exactly", () => {
  expect(percentToRate("3,875")).toBe("0.03875")
  expect(percentToRate("3.5")).toBe("0.035")
  expect(percentToRate("12")).toBe("0.12")
  expect(percentToRate("0")).toBe("0")
  expect(percentToRate("0.0001")).toBe("0.000001")
  expect(percentToRate("1.50")).toBe("0.015")
})

test("percentToRate refuses what the loan rate cannot hold", () => {
  expect(percentToRate("100")).toBeUndefined()
  expect(percentToRate("-3")).toBeUndefined()
  expect(percentToRate("0.00001")).toBeUndefined()
  expect(percentToRate("3%")).toBeUndefined()
  expect(percentToRate("")).toBeUndefined()
})

test("day of month and loan length are bounded whole numbers", () => {
  expect(parseDayOfMonth("5")).toBe(5)
  expect(parseDayOfMonth("31")).toBe(31)
  expect(parseDayOfMonth("0")).toBeUndefined()
  expect(parseDayOfMonth("32")).toBeUndefined()
  expect(parseDayOfMonth("2.5")).toBeUndefined()
  expect(parseLoanMonths("240")).toBe(240)
  expect(parseLoanMonths("1201")).toBeUndefined()
})

test("ratePercent shows a stored rate as the percentage people typed", () => {
  expect(ratePercent(BigDecimal.fromStringUnsafe("0.03875"))).toBe("3.875")
  expect(ratePercent(BigDecimal.fromStringUnsafe("0.12"))).toBe("12")
  expect(ratePercent(BigDecimal.fromStringUnsafe("0"))).toBe("0")
})
