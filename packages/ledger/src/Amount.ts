import { BigDecimal, Schema } from "effect"

// Monetary amounts are exact decimal values encoded as strings in JSON.
// They never go through floating-point arithmetic. Scale is capped at 4
// decimal places and the absolute value at 999,999,999,999.9999, matching the
// COBOL fixed-point field PIC S9(12)V9(4): anything COBOL cannot represent
// exactly is rejected here instead of being silently truncated downstream.
export const MAX_SCALE = 4
const MAX_UNSCALED = 9999999999999999n // 999999999999.9999 at scale 4

export const isValidMoney = (a: BigDecimal.BigDecimal): boolean => {
  const abs = BigDecimal.abs(a)
  if (abs.scale > MAX_SCALE) return false
  return abs.value * 10n ** BigInt(MAX_SCALE - abs.scale) <= MAX_UNSCALED
}

export const Amount = Schema.BigDecimalFromString.check(
  Schema.makeFilter((a) => isValidMoney(a), {
    expected: "a money amount with at most 4 decimal places and |amount| <= 999999999999.9999",
    description: "a valid money amount: at most 4 decimal places, |amount| <= 999999999999.9999"
  })
)
export type Amount = typeof Amount.Type

export const zero: Amount = BigDecimal.fromStringUnsafe("0")

// Unsafe parse for internal values that were already validated (COBOL output,
// database rows). User input goes through `parse`.
export const fromString = (s: string): Amount => BigDecimal.fromStringUnsafe(s)

// Validated parse: rejects malformed, over-precise or overflowing amounts.
export const parse = (s: string): Amount => Schema.decodeSync(Amount)(s)

export const sum = (a: Amount, b: Amount): Amount => BigDecimal.sum(a, b)

export const sumAll = (amounts: Iterable<Amount>): Amount => BigDecimal.sumAll(amounts)

export const negate = (a: Amount): Amount => BigDecimal.negate(a)

export const abs = (a: Amount): Amount => BigDecimal.abs(a)

export const isZero = (a: Amount): boolean => BigDecimal.isZero(a)

export const equals = (a: Amount, b: Amount): boolean => BigDecimal.equals(a, b)

export const format = (a: Amount): string => BigDecimal.format(a)

export const isNegative = (a: Amount): boolean => BigDecimal.isNegative(a)

export const isPositive = (a: Amount): boolean => BigDecimal.isPositive(a)

// Numeric ordering (never compare formatted strings: "9" > "10" as text).
export const Order = BigDecimal.Order

// Number of fractional digits actually carried (trailing zeros ignored).
export const fractionDigits = (a: Amount): number => Math.max(BigDecimal.normalize(a).scale, 0)
