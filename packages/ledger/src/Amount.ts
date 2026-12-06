import { BigDecimal, Schema } from "effect"

// Monetary amounts are exact decimal values encoded as strings in JSON.
// They never go through floating-point arithmetic.
export const Amount = Schema.BigDecimalFromString
export type Amount = typeof Amount.Type

export const zero: Amount = BigDecimal.fromStringUnsafe("0")

export const fromString = (s: string): Amount => BigDecimal.fromStringUnsafe(s)

export const sum = (a: Amount, b: Amount): Amount => BigDecimal.sum(a, b)

export const sumAll = (amounts: Iterable<Amount>): Amount => BigDecimal.sumAll(amounts)

export const negate = (a: Amount): Amount => BigDecimal.negate(a)

export const isZero = (a: Amount): boolean => BigDecimal.isZero(a)

export const equals = (a: Amount, b: Amount): boolean => BigDecimal.equals(a, b)

export const format = (a: Amount): string => BigDecimal.format(a)

export const isNegative = (a: Amount): boolean => BigDecimal.format(a).startsWith("-")
