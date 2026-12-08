import {
  type Account,
  type AccountBalance,
  type AccountForecast,
  type Amount,
  type BudgetStatus,
  type CategoryTotal,
  type Loan,
  type RecurringPayment,
  installmentDueDate,
  isPositive,
  negate,
  Order,
  zero
} from "@dupl3/ledger"
import { toNumber, total } from "./money.ts"

export interface AccountLine {
  readonly id: string
  readonly name: string
  readonly amount: Amount
}

// Bank accounts with what they hold, and debts with what is still owed, in
// the signs people read: a credit card owing 300 shows 300, not -300.
export const accountGroups = (
  accounts: ReadonlyArray<Account>,
  balances: ReadonlyArray<AccountBalance>
): { readonly held: ReadonlyArray<AccountLine>; readonly owed: ReadonlyArray<AccountLine> } => {
  const balanceOf = new Map(balances.map((b) => [b.accountId, b.balance]))
  const lines = (type: Account["type"], sign: (a: Amount) => Amount) =>
    accounts
      .filter((a) => a.type === type)
      .map((a) => ({ id: a.id, name: a.name, amount: sign(balanceOf.get(a.id) ?? zero) }))
  return { held: lines("Asset", (a) => a), owed: lines("Liability", negate) }
}

export interface CashPoint {
  readonly month: string | undefined
  readonly cash: Amount
}

// Cash on the asset accounts today, then at the end of each projected month.
// Only asset accounts count: summed over every account, a double-entry ledger
// always projects zero.
export const cashAhead = (
  accounts: ReadonlyArray<Account>,
  balances: ReadonlyArray<AccountBalance>,
  forecast: ReadonlyArray<AccountForecast>
): ReadonlyArray<CashPoint> => {
  const assetIds = new Set(accounts.filter((a) => a.type === "Asset").map((a) => a.id))
  const today = total(balances.filter((b) => assetIds.has(b.accountId)).map((b) => b.balance))
  const assetForecasts = forecast.filter((f) => assetIds.has(f.accountId))
  const months = [...new Set(assetForecasts.flatMap((f) => f.projections.map((p) => p.month)))].sort()
  const points: Array<CashPoint> = [{ month: undefined, cash: today }]
  for (const month of months) {
    const cash = total(assetForecasts.map((f) => {
      let balance = f.currentBalance
      for (const p of f.projections) if (p.month <= month) balance = p.balance
      return balance
    }))
    points.push({ month, cash })
  }
  return points
}

export interface SpendingRow {
  readonly categoryId: string
  readonly name: string
  readonly spent: Amount
  readonly budget: Amount | undefined
}

// This month's expense categories, largest first, with their budget if any.
export const spendingRows = (
  spending: ReadonlyArray<CategoryTotal>,
  budgets: ReadonlyArray<BudgetStatus>
): ReadonlyArray<SpendingRow> => {
  const rows = new Map<string, SpendingRow>()
  for (const s of spending) {
    if (isPositive(s.total)) rows.set(s.categoryId, { categoryId: s.categoryId, name: s.name, spent: s.total, budget: undefined })
  }
  for (const b of budgets) {
    const row = rows.get(b.categoryId)
    rows.set(b.categoryId, {
      categoryId: b.categoryId,
      name: b.name,
      spent: row?.spent ?? zero,
      budget: b.amount
    })
  }
  return [...rows.values()].sort((a, b) => Order(b.spent, a.spent))
}

export interface LoanView {
  readonly id: string
  readonly name: string
  readonly principal: Amount
  readonly remaining: Amount
  readonly repaidShare: number
  readonly paidMonths: number
  readonly months: number
  readonly next: { readonly amount: Amount; readonly date: Date } | undefined
}

export const loanView = (loan: Loan): LoanView => {
  const remaining = loan.paidMonths === 0 ? loan.principal : (loan.schedule[loan.paidMonths - 1]?.balance ?? zero)
  const nextLine = loan.schedule[loan.paidMonths]
  const principal = toNumber(loan.principal)
  const left = toNumber(remaining)
  return {
    id: loan.id,
    name: loan.name,
    principal: loan.principal,
    remaining,
    repaidShare: principal > 0 ? Math.min(Math.max(1 - left / principal, 0), 1) : 1,
    paidMonths: loan.paidMonths,
    months: loan.months,
    next: nextLine === undefined
      ? undefined
      : { amount: nextLine.payment, date: installmentDueDate(loan.startDate, loan.paidMonths + 1) }
  }
}

// The next recurring payments, soonest first.
export const upcoming = (recurring: ReadonlyArray<RecurringPayment>, count: number): ReadonlyArray<RecurringPayment> =>
  [...recurring].sort((a, b) => a.nextDate.getTime() - b.nextDate.getTime()).slice(0, count)
