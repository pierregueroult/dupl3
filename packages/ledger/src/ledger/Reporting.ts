import { Effect } from "effect"
import * as Amount from "../Amount.ts"
import { formatIsoDay } from "../Day.ts"
import { type Loan, installmentDueDate } from "../Loan.ts"
import { balancesCsv, datedPostingsCsv, type LedgerCore } from "./Core.ts"

// Dated movements (`E,accountId,amount,date` forecast lines) of the
// installments of a loan that are not posted yet and fall due by `until`:
// the payment leaves the asset account, the capital reduces the debt and the
// interest is an expense.
const loanMovements = (loan: Loan, until: Date): ReadonlyArray<string> =>
  loan.schedule
    .filter((line) => line.month > loan.paidMonths)
    .map((line) => ({ line, due: installmentDueDate(loan.startDate, line.month) }))
    .filter(({ due }) => due.getTime() <= until.getTime())
    .flatMap(({ line, due }) => {
      const day = formatIsoDay(due)
      return [
        `E,${loan.assetAccountId},${Amount.format(Amount.negate(line.payment))},${day}`,
        `E,${loan.liabilityAccountId},${Amount.format(line.capital)},${day}`,
        `E,${loan.interestAccountId},${Amount.format(line.interest)},${day}`
      ]
    })

// Every figure of the ledger, computed by COBOL from the stored postings.
export const makeReporting = ({ cobol, repository, requireAccount }: LedgerCore) => {
  const balances = Effect.flatMap(repository.listPostings, (postings) => cobol.balancesFromCsv(balancesCsv(postings)))

  const reconciliation = (accountId: string) =>
    Effect.gen(function*() {
      yield* requireAccount(accountId)
      const postings = yield* repository.listPostings
      const csv = balancesCsv(postings)
      const reconciled = yield* cobol.balancesFromCsv(csv, "1")
      const pending = yield* cobol.balancesFromCsv(csv, "0")
      const entries = yield* repository.listEntries
      return {
        accountId,
        reconciledBalance: reconciled.find((b) => b.accountId === accountId)?.balance ?? Amount.zero,
        pendingBalance: pending.find((b) => b.accountId === accountId)?.balance ?? Amount.zero,
        pendingCount: entries.filter((e) => !e.reconciled && e.postings.some((p) => p.accountId === accountId)).length
      }
    })

  // Recurring payments and the loan installments not yet posted,
  // projected month by month by COBOL, cumulated from each account's
  // current balance.
  const forecast = (until: Date) =>
    Effect.gen(function*() {
      const payments = yield* repository.listRecurring
      const loans = yield* repository.listLoans
      const accounts = yield* repository.listAccounts
      const csv = [
        ...payments.map((r) =>
          `R,${r.accountId},${Amount.format(r.amount)},${r.dayOfMonth},${formatIsoDay(r.nextDate)}`
        ),
        ...loans.flatMap((loan) => loanMovements(loan, until))
      ].join("\n")
      const rows = yield* cobol.forecastFromCsv(csv, formatIsoDay(until))
      const current = new Map((yield* balances).map((b) => [b.accountId, b.balance]))
      const monthsByAccount = new Map<string, Map<string, Amount.Amount>>()
      for (const row of rows) {
        const months = monthsByAccount.get(row.accountId) ?? new Map<string, Amount.Amount>()
        months.set(row.month, Amount.sum(months.get(row.month) ?? Amount.zero, row.total))
        monthsByAccount.set(row.accountId, months)
      }
      const accountIds = [...new Set([...monthsByAccount.keys(), ...accounts.map((a) => a.id)])].sort()
      return accountIds.map((accountId) => {
        const currentBalance = current.get(accountId) ?? Amount.zero
        let balance = currentBalance
        const projections = [...(monthsByAccount.get(accountId)?.entries() ?? [])]
          .sort((a, b) => a[0].localeCompare(b[0]))
          .map(([month, delta]) => {
            balance = Amount.sum(balance, delta)
            return { month, delta, balance }
          })
        return {
          accountId,
          name: accounts.find((a) => a.id === accountId)?.name ?? accountId,
          currentBalance,
          projections
        }
      })
    })

  // Per-account movements of one month (YYYY-MM), computed by COBOL.
  const monthlyMovements = (month: string) =>
    Effect.flatMap(repository.listPostings, (postings) =>
      Effect.map(
        cobol.spendingFromCsv(datedPostingsCsv(postings), month),
        (rows) => new Map(rows.map((r) => [r.accountId, r.balance]))
      ))

  const budgetStatus = (month: string) =>
    Effect.gen(function*() {
      const spentByAccount = yield* monthlyMovements(month)
      const categories = yield* repository.listCategories
      const budgets = yield* repository.listBudgets
      return budgets.map((budget) => {
        const category = categories.find((c) => c.id === budget.categoryId)
        const spent = (category !== undefined ? spentByAccount.get(category.accountId) : undefined) ?? Amount.zero
        return {
          budgetId: budget.id,
          categoryId: budget.categoryId,
          name: category?.name ?? "",
          amount: budget.amount,
          spent,
          remaining: Amount.sum(budget.amount, Amount.negate(spent))
        }
      })
    })

  // Non-zero category totals of one month, largest first.
  const spendingByCategory = (month: string) =>
    Effect.gen(function*() {
      const spentByAccount = yield* monthlyMovements(month)
      const categories = yield* repository.listCategories
      return categories
        .map((c) => ({ categoryId: c.id, name: c.name, total: spentByAccount.get(c.accountId) ?? Amount.zero }))
        .filter((c) => !Amount.isZero(c.total))
        .sort((a, b) => Amount.Order(b.total, a.total))
    })

  // Totals by account type and net worth by COBOL; per-category totals
  // from the account balances.
  const summary = Effect.gen(function*() {
    const accounts = yield* repository.listAccounts
    const postings = yield* repository.listPostings
    const totals = yield* cobol.summary([
      ...accounts.map((a) => `A,${a.id},${a.type}`),
      ...postings.map((p) => `P,${p.accountId},${Amount.format(p.amount)}`)
    ].join("\n"))
    const byAccount = new Map((yield* cobol.balancesFromCsv(balancesCsv(postings))).map((b) => [b.accountId, b.balance]))
    const byCategory = (yield* repository.listCategories).map((c) => ({
      categoryId: c.id,
      name: c.name,
      total: byAccount.get(c.accountId) ?? Amount.zero
    }))
    return { ...totals, byCategory }
  })

  // Trial balance by COBOL: debits and credits per account (all accounts,
  // even without postings) and in total.
  const trialBalance = Effect.gen(function*() {
    const accounts = yield* repository.listAccounts
    const rows = yield* cobol.trialBalance(balancesCsv(yield* repository.listPostings))
    const byAccount = new Map(rows.accounts.map((r) => [r.accountId, r]))
    const lines = accounts
      .map((account) => {
        const row = byAccount.get(account.id)
        return {
          accountId: account.id,
          name: account.name,
          type: account.type,
          debits: row?.debits ?? Amount.zero,
          credits: row?.credits ?? Amount.zero,
          balance: row?.balance ?? Amount.zero
        }
      })
      .sort((a, b) => a.type.localeCompare(b.type) || a.name.localeCompare(b.name))
    return {
      lines,
      totalDebits: rows.total.debits,
      totalCredits: rows.total.credits,
      balanced: Amount.isZero(rows.total.balance)
    }
  })

  return { balances, reconciliation, forecast, budgetStatus, spendingByCategory, summary, trialBalance }
}
