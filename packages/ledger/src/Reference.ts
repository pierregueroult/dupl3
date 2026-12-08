import * as Amount from "./Amount.ts"

// Independent TypeScript reference implementations of the COBOL financial
// computations. The tests compare COBOL output against these to prove the
// subprocess engine and the in-process arithmetic agree.

export type RefValidationStatus = "OK" | "UNBALANCED" | "INVALID_AMOUNT" | "OVERFLOW" | "INVALID_INPUT"

export interface RefValidation {
  readonly status: RefValidationStatus
  readonly postings: number
  readonly difference?: string | undefined
  readonly reason?: string | undefined
}

const AMOUNT_RE = /^-?\d+(\.\d+)?$/

// Mirrors validate.cob: same accept rules (optional sign, digits, one dot,
// max 4 fractional digits, max 12 integer digits) and the same statuses.
export const validateEntryRef = (
  postings: ReadonlyArray<{ readonly amount: string }>
): RefValidation => {
  let total = Amount.zero
  for (const p of postings) {
    const s = p.amount.trim()
    if (!AMOUNT_RE.test(s)) return { status: "INVALID_AMOUNT", postings: postings.length, reason: s }
    const dot = s.indexOf(".")
    const intDigits = (dot === -1 ? s : s.slice(0, dot)).replace("-", "").length
    const fracDigits = dot === -1 ? 0 : s.length - dot - 1
    if (fracDigits > Amount.MAX_SCALE) return { status: "INVALID_AMOUNT", postings: postings.length, reason: s }
    if (intDigits > 12) return { status: "OVERFLOW", postings: postings.length, reason: s }
    total = Amount.sum(total, Amount.fromString(s))
  }
  if (postings.length < 2) return { status: "INVALID_INPUT", postings: postings.length, reason: "needs at least two postings" }
  if (!Amount.isZero(total)) return { status: "UNBALANCED", postings: postings.length, difference: Amount.format(total) }
  return { status: "OK", postings: postings.length }
}

// Mirrors balances.cob: sum of postings per account.
export const balancesRef = (
  postings: ReadonlyArray<{ readonly accountId: string; readonly amount: Amount.Amount }>
): ReadonlyArray<{ readonly accountId: string; readonly balance: Amount.Amount }> => {
  const byAccount = new Map<string, Amount.Amount>()
  for (const p of postings) {
    byAccount.set(p.accountId, Amount.sum(byAccount.get(p.accountId) ?? Amount.zero, p.amount))
  }
  return [...byAccount.entries()]
    .map(([accountId, balance]) => ({ accountId, balance }))
    .sort((a, b) => a.accountId.localeCompare(b.accountId))
}
