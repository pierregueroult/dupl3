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

// Mirrors spending.cob: per-account totals of the postings dated in `month`
// (YYYY-MM), sorted by account id.
export const spendingRef = (
  postings: ReadonlyArray<{ readonly accountId: string; readonly amount: Amount.Amount; readonly date: string }>,
  month: string
): ReadonlyArray<{ readonly accountId: string; readonly balance: Amount.Amount }> =>
  balancesRef(postings.filter((p) => p.date.slice(0, 7) === month))

export type RefAccountType = "Asset" | "Liability" | "Equity" | "Income" | "Expense"

// Mirrors summary.cob: totals by account type; income and expenses reported
// positive; net worth = assets + liabilities (liabilities are credit-negative).
export const summaryRef = (
  accounts: ReadonlyArray<{ readonly id: string; readonly type: RefAccountType }>,
  postings: ReadonlyArray<{ readonly accountId: string; readonly amount: Amount.Amount }>
) => {
  const typeOf = new Map(accounts.map((a) => [a.id, a.type]))
  const totals = new Map<RefAccountType, Amount.Amount>()
  for (const p of postings) {
    const type = typeOf.get(p.accountId)
    if (type === undefined) throw new Error(`posting on undeclared account ${p.accountId}`)
    totals.set(type, Amount.sum(totals.get(type) ?? Amount.zero, p.amount))
  }
  const get = (type: RefAccountType) => totals.get(type) ?? Amount.zero
  return {
    assets: get("Asset"),
    liabilities: get("Liability"),
    equity: get("Equity"),
    income: Amount.negate(get("Income")),
    expenses: get("Expense"),
    netWorth: Amount.sum(get("Asset"), get("Liability"))
  }
}

const pad2 = (n: number) => String(n).padStart(2, "0")

// Mirrors forecast.cob: recurring payments repeated monthly from `nextDate`
// (day of month clamped to the month's length) and single dated movements,
// summed per "accountId|YYYY-MM" up to `until` inclusive, sorted by key.
export const forecastRef = (
  recurring: ReadonlyArray<{
    readonly accountId: string
    readonly amount: Amount.Amount
    readonly dayOfMonth: number
    readonly nextDate: string
  }>,
  movements: ReadonlyArray<{ readonly accountId: string; readonly amount: Amount.Amount; readonly date: string }>,
  until: string
): ReadonlyArray<{ readonly key: string; readonly total: Amount.Amount }> => {
  const totals = new Map<string, Amount.Amount>()
  const add = (accountId: string, date: string, amount: Amount.Amount) => {
    const key = `${accountId}|${date.slice(0, 7)}`
    totals.set(key, Amount.sum(totals.get(key) ?? Amount.zero, amount))
  }
  for (const r of recurring) {
    let date = r.nextDate
    while (date <= until) {
      add(r.accountId, date, r.amount)
      let year = Number(date.slice(0, 4))
      let month = Number(date.slice(5, 7)) + 1
      if (month === 13) {
        month = 1
        year++
      }
      const length = new Date(Date.UTC(year, month, 0)).getUTCDate()
      date = `${year}-${pad2(month)}-${pad2(Math.min(r.dayOfMonth, length))}`
    }
  }
  for (const m of movements) {
    if (m.date <= until) add(m.accountId, m.date, m.amount)
  }
  return [...totals.entries()]
    .map(([key, total]) => ({ key, total }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
}

// Fixed-point helpers on bigint (value * 10^scale), independent of BigDecimal.
const toScaled = (value: string, scale: number): bigint => {
  const [int, frac = ""] = value.split(".")
  return BigInt(int! + frac.padEnd(scale, "0").slice(0, scale))
}
// Half-up division of non-negative numbers.
const divHalfUp = (a: bigint, b: bigint): bigint => (2n * a + b) / (2n * b)
const fromCents = (cents: bigint): Amount.Amount => {
  const sign = cents < 0n ? "-" : ""
  const abs = cents < 0n ? -cents : cents
  return Amount.fromString(`${sign}${abs / 100n}.${String(abs % 100n).padStart(2, "0")}`)
}

// Mirrors amortize.cob: constant monthly payment (annuity), r = rate / 12 at
// 20 decimals, (1 + r)^-n by successive divisions at 30 decimals, cents
// rounded half up, the last month repaying the remaining balance.
export const amortizeRef = (principal: string, annualRate: string, months: number) => {
  const p = toScaled(principal, 2)
  const r = divHalfUp(toScaled(annualRate, 6) * 10n ** 20n, 12n * 10n ** 6n)
  let instalment: bigint
  if (r === 0n) {
    instalment = divHalfUp(p, BigInt(months))
  } else {
    const onePlusR = 10n ** 20n + r
    let discount = 10n ** 30n
    for (let i = 0; i < months; i++) discount = divHalfUp(discount * 10n ** 20n, onePlusR)
    instalment = divHalfUp(p * r * 10n ** 10n, 10n ** 30n - discount)
  }
  let balance = p
  const lines = []
  for (let month = 1; month <= months; month++) {
    const interest = divHalfUp(balance * r, 10n ** 20n)
    const capital = month === months ? balance : instalment - interest
    balance -= capital
    lines.push({
      month,
      payment: fromCents(capital + interest),
      interest: fromCents(interest),
      capital: fromCents(capital),
      balance: fromCents(balance)
    })
  }
  return lines
}

// Mirrors trial.cob: per account, debits = sum of the positive postings,
// credits = minus the sum of the negative ones, balance = debits - credits;
// plus the same three figures in total.
export const trialBalanceRef = (
  postings: ReadonlyArray<{ readonly accountId: string; readonly amount: Amount.Amount }>
) => {
  const rows = new Map<string, { debits: Amount.Amount; credits: Amount.Amount }>()
  let debits = Amount.zero
  let credits = Amount.zero
  for (const p of postings) {
    const row = rows.get(p.accountId) ?? { debits: Amount.zero, credits: Amount.zero }
    if (Amount.isPositive(p.amount)) {
      row.debits = Amount.sum(row.debits, p.amount)
      debits = Amount.sum(debits, p.amount)
    } else {
      row.credits = Amount.sum(row.credits, Amount.negate(p.amount))
      credits = Amount.sum(credits, Amount.negate(p.amount))
    }
    rows.set(p.accountId, row)
  }
  const line = (accountId: string, d: Amount.Amount, c: Amount.Amount) =>
    ({ accountId, debits: d, credits: c, balance: Amount.sum(d, Amount.negate(c)) })
  return {
    accounts: [...rows.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([accountId, r]) => line(accountId, r.debits, r.credits)),
    total: line("TOTAL", debits, credits)
  }
}
