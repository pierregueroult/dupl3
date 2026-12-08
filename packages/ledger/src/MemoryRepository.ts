import { Effect, Ref } from "effect"
import type { Account } from "./Account.ts"
import type { Budget } from "./Budget.ts"
import { type CategoryRule, matchKey } from "./Rule.ts"
import type { Category } from "./Category.ts"
import type { JournalEntry } from "./Entry.ts"
import type { LedgerRepository } from "./LedgerRepository.ts"
import type { Loan } from "./Loan.ts"
import type { RecurringPayment } from "./Recurring.ts"
import type { Workspace } from "./Workspace.ts"

interface State {
  readonly accounts: ReadonlyArray<Account>
  readonly categories: ReadonlyArray<Category>
  readonly entries: ReadonlyArray<JournalEntry>
  readonly reconciled: ReadonlySet<string>
  readonly budgets: ReadonlyArray<Budget>
  readonly rules: ReadonlyArray<CategoryRule>
  readonly recurring: ReadonlyArray<RecurringPayment>
  readonly loans: ReadonlyArray<Loan>
}

const emptyState: State = {
  accounts: [],
  categories: [],
  entries: [],
  reconciled: new Set(),
  budgets: [],
  rules: [],
  recurring: [],
  loans: []
}

const sameName = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase()

// The stored entry an incoming one duplicates: same idempotency key, or a
// second reversal of the same original.
const duplicateOf = (entries: ReadonlyArray<JournalEntry>, entry: JournalEntry): JournalEntry | undefined =>
  entries.find((e) =>
    (entry.idempotencyKey !== undefined && e.idempotencyKey === entry.idempotencyKey) ||
    (entry.reverses !== undefined && e.reverses === entry.reverses)
  )

// Appends the entries that are not duplicates; returns what is stored for each.
const appendEntries = (
  state: State,
  incoming: ReadonlyArray<JournalEntry>
): readonly [ReadonlyArray<JournalEntry>, State] => {
  let entries = state.entries
  const stored = incoming.map((entry) => {
    const duplicate = duplicateOf(entries, entry)
    if (duplicate !== undefined) return duplicate
    entries = [...entries, entry]
    return entry
  })
  return [stored, { ...state, entries }]
}

// In-memory storage of one workspace (dev and tests). Every write is a
// single `Ref.modify`, so it is atomic with respect to concurrent fibers.
export const makeMemoryRepository = (workspace: Workspace): Effect.Effect<LedgerRepository> =>
  Effect.map(Ref.make(emptyState), (state): LedgerRepository => {
    const read = <A>(f: (s: State) => A): Effect.Effect<A> => Effect.map(Ref.get(state), f)

    return {
      workspace,

      listAccounts: read((s) => s.accounts),
      insertAccount: (account) => Ref.update(state, (s) => ({ ...s, accounts: [...s.accounts, account] })),

      listCategories: read((s) => s.categories),
      insertCategory: (category, account) =>
        Ref.modify(state, (s): readonly [{ readonly category: Category; readonly created: boolean }, State] => {
          const existing = s.categories.find((c) => sameName(c.name, category.name))
          if (existing !== undefined) return [{ category: existing, created: false }, s]
          return [
            { category, created: true },
            { ...s, accounts: [...s.accounts, account], categories: [...s.categories, category] }
          ]
        }),

      listEntries: read((s) => s.entries.map((e) => ({ ...e, reconciled: s.reconciled.has(e.id) }))),
      findEntry: (entryId) =>
        read((s) => {
          const entry = s.entries.find((e) => e.id === entryId)
          return entry === undefined ? undefined : { ...entry, reconciled: s.reconciled.has(entry.id) }
        }),
      findByIdempotencyKey: (key) => read((s) => s.entries.find((e) => e.idempotencyKey === key)),
      findTakenKeys: (keys) =>
        read((s) => {
          const wanted = new Set(keys)
          return new Set(s.entries.flatMap((e) => (e.idempotencyKey !== undefined && wanted.has(e.idempotencyKey) ? [e.idempotencyKey] : [])))
        }),
      findReversalOf: (entryId) => read((s) => s.entries.find((e) => e.reverses === entryId)),
      insertEntries: (entries) => Ref.modify(state, (s) => appendEntries(s, entries)),
      setReconciled: (entryId, reconciled) =>
        Ref.modify(state, (s) => {
          if (!s.entries.some((e) => e.id === entryId)) return [false, s]
          const next = new Set(s.reconciled)
          if (reconciled) next.add(entryId)
          else next.delete(entryId)
          return [true, { ...s, reconciled: next }]
        }),
      listPostings: read((s) =>
        s.entries.flatMap((entry) =>
          entry.postings.map((p) => ({
            accountId: p.accountId,
            amount: p.amount,
            date: entry.date,
            reconciled: s.reconciled.has(entry.id)
          }))
        )
      ),

      listBudgets: read((s) => s.budgets),
      upsertBudget: (budget) =>
        Ref.modify(state, (s) => {
          const existing = s.budgets.find((b) => b.categoryId === budget.categoryId)
          if (existing === undefined) return [budget, { ...s, budgets: [...s.budgets, budget] }]
          const updated: Budget = { ...existing, amount: budget.amount }
          return [updated, { ...s, budgets: s.budgets.map((b) => (b.id === existing.id ? updated : b)) }]
        }),

      listRules: read((s) => [...s.rules].sort((a, b) => (matchKey(a.pattern) < matchKey(b.pattern) ? -1 : 1))),
      upsertRule: (rule) =>
        Ref.modify(state, (s): readonly [CategoryRule, State] => {
          const existing = s.rules.find((r) => matchKey(r.pattern) === matchKey(rule.pattern))
          if (existing === undefined) return [rule, { ...s, rules: [...s.rules, rule] }]
          const updated: CategoryRule = { ...rule, id: existing.id }
          return [updated, { ...s, rules: s.rules.map((r) => (r.id === existing.id ? updated : r)) }]
        }),
      deleteRule: (ruleId) =>
        Ref.modify(state, (s) => [
          s.rules.some((r) => r.id === ruleId),
          { ...s, rules: s.rules.filter((r) => r.id !== ruleId) }
        ]),
      deleteBudget: (budgetId) =>
        Ref.modify(state, (s) => [
          s.budgets.some((b) => b.id === budgetId),
          { ...s, budgets: s.budgets.filter((b) => b.id !== budgetId) }
        ]),

      listRecurring: read((s) => s.recurring),
      deleteRecurring: (paymentId) =>
        Ref.modify(state, (s) => [
          s.recurring.some((r) => r.id === paymentId),
          { ...s, recurring: s.recurring.filter((r) => r.id !== paymentId) }
        ]),
      insertRecurring: (payment) => Ref.update(state, (s) => ({ ...s, recurring: [...s.recurring, payment] })),
      recordOccurrence: (entry, paymentId, nextDate) =>
        Ref.modify(state, (s) => {
          const [[stored], next] = appendEntries(s, [entry])
          const recurring = next.recurring.map((r) =>
            r.id === paymentId && r.nextDate.getTime() < nextDate.getTime() ? { ...r, nextDate } : r
          )
          return [stored ?? entry, { ...next, recurring }]
        }),

      listLoans: read((s) => s.loans),
      insertLoan: (loan, liabilityAccount, drawing) =>
        Ref.update(state, (s) => {
          const [, next] = appendEntries({ ...s, accounts: [...s.accounts, liabilityAccount] }, [drawing])
          return { ...next, loans: [...next.loans, loan] }
        }),
      recordInstallment: (entry, loanId, installment) =>
        Ref.modify(state, (s) => {
          const [[stored], next] = appendEntries(s, [entry])
          const loans = next.loans.map((l) =>
            l.id === loanId && l.paidMonths < installment ? { ...l, paidMonths: installment } : l
          )
          return [stored ?? entry, { ...next, loans }]
        })
    }
  })
