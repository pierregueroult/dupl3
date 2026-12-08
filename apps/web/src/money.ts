import { type Amount, format, fromString, isNegative, negate, sum, zero } from "@dupl3/ledger"

// Display of exact amounts: grouped thousands, at least two decimals, a true
// minus sign. Works on the decimal text, never through a float.
export const formatMoney = (amount: Amount): string => {
  const text = format(amount)
  const negative = text.startsWith("-")
  const [int = "0", frac = ""] = (negative ? text.slice(1) : text).split(".")
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, ",")
  return `${negative ? "−" : ""}${grouped}.${frac.padEnd(2, "0")}`
}

// Approximate value, for chart geometry only.
export const toNumber = (amount: Amount): number => Number(format(amount))

export const minus = (a: Amount, b: Amount): Amount => sum(a, negate(b))

export const total = (amounts: Iterable<Amount>): Amount => {
  let result = zero
  for (const a of amounts) result = sum(result, a)
  return result
}

export { fromString, isNegative }
