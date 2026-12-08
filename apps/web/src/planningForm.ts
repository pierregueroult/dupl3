import { MAX_LOAN_MONTHS, MAX_RATE_SCALE } from "@dupl3/ledger"
import { BigDecimal } from "effect"

// Form fields of the Planning page, turned into what the API expects. Each
// helper answers undefined when the field is not acceptable.

// "3,875" (percent) -> "0.03875" (fraction), shifted on the text so it stays
// exact. Rates go up to 6 decimals as a fraction, so 4 as a percentage.
export const percentToRate = (input: string): string | undefined => {
  const text = input.trim().replace(",", ".")
  const match = /^(\d{1,2})(?:\.(\d+))?$/.exec(text)
  if (match === null) return undefined
  const whole = match[1]!.padStart(2, "0")
  const fraction = (match[2] ?? "").replace(/0+$/, "")
  if (fraction.length > MAX_RATE_SCALE - 2) return undefined
  const digits = `${whole}${fraction}`.replace(/0+$/, "")
  return digits === "" ? "0" : `0.${digits}`
}

const wholeNumber = (input: string, min: number, max: number): number | undefined => {
  const text = input.trim()
  if (!/^\d+$/.test(text)) return undefined
  const value = Number(text)
  return value >= min && value <= max ? value : undefined
}

export const parseDayOfMonth = (input: string): number | undefined => wholeNumber(input, 1, 31)

export const parseLoanMonths = (input: string): number | undefined => wholeNumber(input, 1, MAX_LOAN_MONTHS)

// A fraction (0.03875) shown as a percentage ("3.875").
export const ratePercent = (rate: BigDecimal.BigDecimal): string =>
  BigDecimal.format(BigDecimal.normalize(BigDecimal.multiply(rate, BigDecimal.fromBigInt(100n))))
