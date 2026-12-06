import { Context, Effect, Layer, Ref, Schema } from "effect"
import * as Amount from "./Amount.ts"
import { Account, Currency, NewAccount, UnknownAccount } from "./Account.ts"
import { Budget, BudgetStatus, InvalidBudget, NewBudget } from "./Budget.ts"
import { Category, DuplicateCategory, NewCategory, UnknownCategory } from "./Category.ts"
import { CsvImportError, parseImportRows } from "./Csv.ts"
import { EntryStatus, InvalidEntry, JournalEntry, NewEntry, UnknownEntry, UnbalancedEntry } from "./Entry.ts"
import { InvalidRecurring, NewRecurringPayment, RecurringPayment, advanceMonth, nextOccurrence } from "./Recurring.ts"
import { InvalidLoan, Loan, NewLoan } from "./Loan.ts"
import { Cobol, CobolError, Summary } from "./Cobol.ts"
import { Workspace } from "./Workspace.ts"

export type PostError = UnbalancedEntry | InvalidEntry | UnknownAccount | UnknownCategory | CobolError

// A persistence-layer failure (e.g. SQL), surfaced by store implementations.
export class StoreError extends Schema.TaggedError<StoreError>()("StoreError", {
  reason: Schema.String
}) {}

export interface ImportResult {
  readonly imported: number
  readonly entries: ReadonlyArray<JournalEntry>
}

export interface CategoryTotal {
  readonly categoryId: string
  readonly name: string
  readonly total: Amount.Amount
}

export interface LedgerSummary extends Summary {
  readonly byCategory: ReadonlyArray<CategoryTotal>
}

export interface ReconciliationStatus {
  readonly accountId: string
  readonly reconciledBalance: Amount.Amount
  readonly pendingBalance: Amount.Amount
  readonly pendingCount: number
}

export interface RecurringResult {
  readonly processed: number
  readonly entries: ReadonlyArray<JournalEntry>
}

export interface ForecastMonth {
  readonly month: string
  readonly delta: Amount.Amount
  readonly balance: Amount.Amount
}

export interface AccountForecast {
  readonly accountId: string
  readonly name: string
  readonly currentBalance: Amount.Amount
  readonly projections: ReadonlyArray<ForecastMonth>
}

// The double-entry journal. Posted entries are immutable: a correction is a
// new entry with `reverses` pointing at the original.
export class Ledger extends Context.Service<Ledger, {
  // The workspace this ledger belongs to (isolation boundary).
  readonly workspace: Workspace
  readonly createAccount: (input: NewAccount) => Effect.Effect<Account>
  readonly listAccounts: Effect.Effect<ReadonlyArray<Account>>
  readonly createCategory: (input: NewCategory) => Effect.Effect<Category, DuplicateCategory>
  readonly listCategories: Effect.Effect<ReadonlyArray<Category>>
  readonly post: (entry: NewEntry) => Effect.Effect<JournalEntry, PostError>
  // Correction of a posted entry: a new entry with negated postings and
  // `reverses` pointing at the original. Idempotent: reversing twice returns
  // the same reversal entry.
  readonly reverse: (entryId: string) => Effect.Effect<JournalEntry, UnknownEntry | PostError>
  readonly importCsv: (input: {
    accountId: string
    csv: string
  }) => Effect.Effect<ImportResult, PostError | CsvImportError | DuplicateCategory>
  readonly listEntries: Effect.Effect<ReadonlyArray<EntryStatus>>
  readonly reconcile: (entryId: string) => Effect.Effect<void, UnknownEntry>
  readonly unreconcile: (entryId: string) => Effect.Effect<void, UnknownEntry>
  readonly reconciliation: (
    accountId: string
  ) => Effect.Effect<ReconciliationStatus, CobolError>
  readonly addRecurring: (
    input: NewRecurringPayment
  ) => Effect.Effect<RecurringPayment, UnknownAccount | UnknownCategory | InvalidRecurring>
  readonly listRecurring: Effect.Effect<ReadonlyArray<RecurringPayment>>
  readonly processRecurring: (now?: Date) => Effect.Effect<RecurringResult, PostError>
  readonly forecast: (until: Date) => Effect.Effect<ReadonlyArray<AccountForecast>, CobolError>
  readonly createLoan: (
    input: NewLoan
  ) => Effect.Effect<Loan, UnknownAccount | InvalidLoan | PostError | CobolError | DuplicateCategory>
  readonly listLoans: Effect.Effect<ReadonlyArray<Loan>>
  readonly processLoans: (now?: Date) => Effect.Effect<RecurringResult, PostError>
  readonly setBudget: (input: NewBudget) => Effect.Effect<Budget, UnknownCategory | InvalidBudget>
  readonly listBudgets: Effect.Effect<ReadonlyArray<Budget>>
  readonly budgetStatus: (
    month: string
  ) => Effect.Effect<ReadonlyArray<BudgetStatus>, CobolError>
  readonly spendingByCategory: (
    month: string
  ) => Effect.Effect<ReadonlyArray<CategoryTotal>, CobolError>
  readonly balances: Effect.Effect<
    ReadonlyArray<{ readonly accountId: string; readonly balance: Amount.Amount }>,
    CobolError
  >
  readonly summary: Effect.Effect<LedgerSummary, CobolError>
}>()("dupl3/Ledger") {
  // In-memory implementation. PostgreSQL becomes the authoritative store
  // behind this same service interface.
  // Builds one in-memory ledger instance (one workspace). `layerMemory` is a
  // single shared instance; `LedgerStore` builds one per user.
  static readonly makeMemory = (
    workspace: Workspace = { id: "memory", name: "In-memory workspace" }
  ) => Effect.gen(function*() {
      const accounts = yield* Ref.make<ReadonlyArray<Account>>([])
      const categories = yield* Ref.make<ReadonlyArray<Category>>([])
      const entries = yield* Ref.make<ReadonlyArray<JournalEntry>>([])
      const reconciled = yield* Ref.make<ReadonlyArray<string>>([])
      const budgets = yield* Ref.make<ReadonlyArray<Budget>>([])
      const recurring = yield* Ref.make<ReadonlyArray<RecurringPayment>>([])
      const loans = yield* Ref.make<ReadonlyArray<Loan>>([])
      const cobol = yield* Cobol

      const createAccount = (input: NewAccount): Effect.Effect<Account> =>
        Effect.gen(function*() {
          const account: Account = { id: crypto.randomUUID(), ...input }
          yield* Ref.update(accounts, (list) => [...list, account])
          return account
        })

      const listAccounts = Ref.get(accounts)

      const createCategory = (input: NewCategory): Effect.Effect<Category, DuplicateCategory> =>
        Effect.gen(function*() {
          const existing = yield* Ref.get(categories)
          if (existing.some((c) => c.name.toLowerCase() === input.name.toLowerCase())) {
            return yield* new DuplicateCategory({ name: input.name })
          }
          const account = yield* createAccount({
            name: input.name,
            type: input.accountType,
            currency: input.currency
          })
          const category: Category = { id: crypto.randomUUID(), name: input.name, accountId: account.id }
          yield* Ref.update(categories, (list) => [...list, category])
          return category
        })

      const listCategories = Ref.get(categories)

      const reconcile = (entryId: string): Effect.Effect<void, UnknownEntry> =>
        Effect.gen(function*() {
          const all = yield* Ref.get(entries)
          if (!all.some((e) => e.id === entryId)) {
            return yield* new UnknownEntry({ entryId })
          }
          yield* Ref.update(reconciled, (list) => list.includes(entryId) ? list : [...list, entryId])
        })

      const unreconcile = (entryId: string): Effect.Effect<void, UnknownEntry> =>
        Effect.gen(function*() {
          const all = yield* Ref.get(entries)
          if (!all.some((e) => e.id === entryId)) {
            return yield* new UnknownEntry({ entryId })
          }
          yield* Ref.update(reconciled, (list) => list.filter((id) => id !== entryId))
        })

      const listEntries: Effect.Effect<ReadonlyArray<EntryStatus>> = Effect.gen(function*() {
        const all = yield* Ref.get(entries)
        const rec = new Set(yield* Ref.get(reconciled))
        return all.map((e) => ({ ...e, reconciled: rec.has(e.id) }))
      })

      // Postings CSV with reconciliation flag: `accountId,amount,0|1`.
      const postingsCsv = Effect.gen(function*() {
        const all = yield* Ref.get(entries)
        const rec = new Set(yield* Ref.get(reconciled))
        return all
          .flatMap((entry) =>
            entry.postings.map(
              (p) => `${p.accountId},${Amount.format(p.amount)},${rec.has(entry.id) ? "1" : "0"}`
            )
          )
          .join("\n")
      })

      const reconciliation = (accountId: string): Effect.Effect<ReconciliationStatus, CobolError> =>
        Effect.gen(function*() {
          const csv = yield* postingsCsv
          const rec = yield* cobol.balancesFromCsv(csv, "1")
          const pend = yield* cobol.balancesFromCsv(csv, "0")
          const recBal = rec.find((b) => b.accountId === accountId)?.balance ?? Amount.zero
          const pendBal = pend.find((b) => b.accountId === accountId)?.balance ?? Amount.zero
          const all = yield* Ref.get(entries)
          const recSet = new Set(yield* Ref.get(reconciled))
          const pendingCount = all.filter(
            (e) => !recSet.has(e.id) && e.postings.some((p) => p.accountId === accountId)
          ).length
          return { accountId, reconciledBalance: recBal, pendingBalance: pendBal, pendingCount }
        })

      const postEntry = (entry: JournalEntry): Effect.Effect<JournalEntry, PostError> =>
        Effect.gen(function*() {
          if (entry.postings.length < 2) {
            return yield* new InvalidEntry({
              entryId: entry.id,
              reason: "an entry needs at least two postings"
            })
          }
          const knownAccounts = new Set((yield* Ref.get(accounts)).map((a) => a.id))
          for (const posting of entry.postings) {
            if (!knownAccounts.has(posting.accountId)) {
              return yield* new UnknownAccount({ accountId: posting.accountId })
            }
          }
          if (entry.categoryId !== undefined) {
            const knownCategories = new Set((yield* Ref.get(categories)).map((c) => c.id))
            if (!knownCategories.has(entry.categoryId)) {
              return yield* new UnknownCategory({ categoryId: entry.categoryId })
            }
          }
          // Balance, amount validity and overflow are verified by the COBOL
          // engine (validate.cob), not by in-process arithmetic.
          const validation = yield* cobol.validateEntry({
            id: entry.id,
            postings: entry.postings.map((p) => ({ accountId: p.accountId, amount: Amount.format(p.amount) }))
          })
          if (validation.status === "UNBALANCED") {
            return yield* new UnbalancedEntry({
              entryId: entry.id,
              difference: validation.difference ?? Amount.format(Amount.sumAll(entry.postings.map((p) => p.amount)))
            })
          }
          if (validation.status !== "OK") {
            return yield* new InvalidEntry({ entryId: entry.id, reason: validation.reason ?? validation.status })
          }
          yield* Ref.update(entries, (list) => [...list, entry])
          return entry
        })

      const post = (input: NewEntry): Effect.Effect<JournalEntry, PostError> =>
        Effect.gen(function*() {
          // Duplicate submission of the same operation returns the original.
          if (input.idempotencyKey !== undefined) {
            const existing = (yield* Ref.get(entries)).find((e) => e.idempotencyKey === input.idempotencyKey)
            if (existing !== undefined) return existing
          }
          return yield* postEntry({ id: crypto.randomUUID(), ...input })
        })

      const reverse = (entryId: string): Effect.Effect<JournalEntry, UnknownEntry | PostError> =>
        Effect.gen(function*() {
          const all = yield* Ref.get(entries)
          const original = all.find((e) => e.id === entryId)
          if (original === undefined) return yield* new UnknownEntry({ entryId })
          const existing = all.find((e) => e.reverses === entryId)
          if (existing !== undefined) return existing
          return yield* postEntry({
            id: crypto.randomUUID(),
            date: new Date(),
            description: `Reversal: ${original.description}`,
            postings: original.postings.map((p) => ({ accountId: p.accountId, amount: Amount.negate(p.amount) })),
            categoryId: original.categoryId,
            reverses: entryId
          })
        })

      // One bank-statement row becomes one balanced entry: the target account
      // moves by `amount`, the category's account moves by `-amount`.
      const importCsv = (input: {
        accountId: string
        csv: string
      }): Effect.Effect<ImportResult, PostError | CsvImportError | DuplicateCategory> =>
        Effect.gen(function*() {
          const parsed = parseImportRows(input.csv)
          if (parsed instanceof CsvImportError) return yield* parsed
          const rows = parsed
          const knownAccounts = new Set((yield* Ref.get(accounts)).map((a) => a.id))
          if (!knownAccounts.has(input.accountId)) {
            return yield* new UnknownAccount({ accountId: input.accountId })
          }
          const imported: JournalEntry[] = []
          for (const row of rows) {
            const line = row.line
            const date = yield* Effect.try({
              try: () => Schema.decodeUnknownSync(Schema.DateFromString)(row.date),
              catch: () => new CsvImportError({ line, reason: `invalid date "${row.date}"` })
            })
            const amount = yield* Effect.try({
              try: () => Amount.fromString(row.amount),
              catch: () => new CsvImportError({ line, reason: `invalid amount "${row.amount}"` })
            })
            const category = yield* findOrCreateCategory(
              row.category ?? "Uncategorized",
              Amount.isNegative(amount) ? "Expense" : "Income",
              "EUR"
            )
            const entry = yield* postEntry({
              id: crypto.randomUUID(),
              date,
              description: row.description,
              postings: [
                { accountId: input.accountId, amount },
                { accountId: category.accountId, amount: Amount.negate(amount) }
              ],
              categoryId: category.id
            })
            imported.push(entry)
          }
          return { imported: imported.length, entries: imported }
        })

      const balances = Effect.gen(function*() {
        const csv = yield* postingsCsv
        return yield* cobol.balancesFromCsv(csv)
      })

      const addRecurring = (
        input: NewRecurringPayment
      ): Effect.Effect<RecurringPayment, UnknownAccount | UnknownCategory | InvalidRecurring> =>
        Effect.gen(function*() {
          const knownAccounts = new Set((yield* Ref.get(accounts)).map((a) => a.id))
          if (!knownAccounts.has(input.accountId)) {
            return yield* new UnknownAccount({ accountId: input.accountId })
          }
          const cats = yield* Ref.get(categories)
          if (!cats.some((c) => c.id === input.categoryId)) {
            return yield* new UnknownCategory({ categoryId: input.categoryId })
          }
          if (Amount.isZero(input.amount)) {
            return yield* new InvalidRecurring({ reason: "amount must be non-zero" })
          }
          const payment: RecurringPayment = {
            id: crypto.randomUUID(),
            ...input,
            nextDate: nextOccurrence(input.dayOfMonth, new Date())
          }
          yield* Ref.update(recurring, (list) => [...list, payment])
          return payment
        })

      const listRecurring = Ref.get(recurring)

      // Posts one balanced entry per due date (nextDate <= now), then moves
      // nextDate forward, so re-running never double-posts.
      const processRecurring = (now: Date = new Date()): Effect.Effect<RecurringResult, PostError> =>
        Effect.gen(function*() {
          const recs = yield* Ref.get(recurring)
          const cats = yield* Ref.get(categories)
          const created: JournalEntry[] = []
          for (const r of recs) {
            const category = cats.find((c) => c.id === r.categoryId)
            if (category === undefined) continue
            let next = r.nextDate
            while (next.getTime() <= now.getTime()) {
              const entry = yield* postEntry({
                id: crypto.randomUUID(),
                date: next,
                description: r.description,
                postings: [
                  { accountId: r.accountId, amount: r.amount },
                  { accountId: category.accountId, amount: Amount.negate(r.amount) }
                ],
                categoryId: r.categoryId
              })
              created.push(entry)
              next = advanceMonth(next, r.dayOfMonth)
            }
            if (next.getTime() !== r.nextDate.getTime()) {
              yield* Ref.update(recurring, (list) =>
                list.map((x) => (x.id === r.id ? { ...x, nextDate: next } : x))
              )
            }
          }
          return { processed: created.length, entries: created }
        })

      // Cash-flow forecast: recurring payments projected month by month by
      // COBOL, cumulated from each account's current balance.
      const forecast = (until: Date): Effect.Effect<ReadonlyArray<AccountForecast>, CobolError> =>
        Effect.gen(function*() {
          const recs = yield* Ref.get(recurring)
          const accts = yield* Ref.get(accounts)
          const csv = recs
            .map((r) => `R,${r.accountId},${Amount.format(r.amount)},${r.dayOfMonth},${r.nextDate.toISOString().slice(0, 10)}`)
            .join("\n")
          const rows = yield* cobol.forecastFromCsv(csv, until.toISOString().slice(0, 10))
          const balances = yield* cobol.balancesFromCsv(yield* postingsCsv)
          const currentByAccount = new Map(balances.map((b) => [b.accountId, b.balance]))
          const monthsByAccount = new Map<string, Map<string, Amount.Amount>>()
          for (const row of rows) {
            let months = monthsByAccount.get(row.accountId)
            if (months === undefined) {
              months = new Map()
              monthsByAccount.set(row.accountId, months)
            }
            months.set(row.month, Amount.sum(months.get(row.month) ?? Amount.zero, row.total))
          }
          const accountIds = [...new Set([...monthsByAccount.keys(), ...accts.map((a) => a.id)])].sort()
          return accountIds.map((accountId) => {
            const current = currentByAccount.get(accountId) ?? Amount.zero
            const months = [...(monthsByAccount.get(accountId)?.entries() ?? [])]
              .sort((a, b) => a[0].localeCompare(b[0]))
            let balance = current
            const projections = months.map(([month, delta]) => {
              balance = Amount.sum(balance, delta)
              return { month, delta, balance }
            })
            return {
              accountId,
              name: accts.find((a) => a.id === accountId)?.name ?? accountId,
              currentBalance: current,
              projections
            }
          })
        })

      const findOrCreateCategory = (
        name: string,
        accountType: "Expense" | "Income",
        currency: Currency
      ): Effect.Effect<Category, DuplicateCategory> =>
        Effect.gen(function*() {
          const all = yield* Ref.get(categories)
          const found = all.find((c) => c.name.toLowerCase() === name.toLowerCase())
          if (found !== undefined) return found
          return yield* createCategory({ name, accountType, currency })
        })

      // A loan: creates its Liability account, posts the drawing entry
      // (+principal on the asset account, -principal on the liability), and
      // computes the amortization schedule with COBOL.
      const createLoan = (
        input: NewLoan
      ): Effect.Effect<Loan, UnknownAccount | InvalidLoan | PostError | CobolError | DuplicateCategory> =>
        Effect.gen(function*() {
          const knownAccounts = new Set((yield* Ref.get(accounts)).map((a) => a.id))
          if (!knownAccounts.has(input.accountId)) {
            return yield* new UnknownAccount({ accountId: input.accountId })
          }
          if (Amount.isZero(input.principal) || Amount.format(input.principal).startsWith("-")) {
            return yield* new InvalidLoan({ reason: "principal must be positive" })
          }
          const assetAccount = (yield* Ref.get(accounts)).find((a) => a.id === input.accountId)!
          const liabilityAccount = yield* createAccount({
            name: `Loan: ${input.name}`,
            type: "Liability",
            currency: assetAccount.currency
          })
          const interestCategory = yield* findOrCreateCategory("Loan interest", "Expense", assetAccount.currency)
          const schedule = yield* cobol.amortize(
            Amount.format(input.principal),
            Amount.format(input.annualRate),
            input.months
          )
          const loan: Loan = {
            id: crypto.randomUUID(),
            name: input.name,
            assetAccountId: input.accountId,
            liabilityAccountId: liabilityAccount.id,
            interestAccountId: interestCategory.accountId,
            principal: input.principal,
            annualRate: input.annualRate,
            months: input.months,
            startDate: new Date(),
            schedule: schedule.map((l) => ({ ...l })),
            paidMonths: 0
          }
          yield* postEntry({
            id: crypto.randomUUID(),
            date: loan.startDate,
            description: `Loan drawn: ${input.name}`,
            postings: [
              { accountId: input.accountId, amount: input.principal },
              { accountId: liabilityAccount.id, amount: Amount.negate(input.principal) }
            ]
          })
          yield* Ref.update(loans, (list) => [...list, loan])
          return loan
        })

      const listLoans = Ref.get(loans)

      // Posts one balanced entry per due loan installment (like recurring
      // payments), then advances paidMonths, so re-running never double-posts.
      const processLoans = (now: Date = new Date()): Effect.Effect<RecurringResult, PostError> =>
        Effect.gen(function*() {
          const all = yield* Ref.get(loans)
          const created: JournalEntry[] = []
          for (const initial of all) {
            let loan = initial
            while (loan.paidMonths < loan.months) {
              const due = advanceMonth(loan.startDate, loan.paidMonths + 1)
              if (due.getTime() > now.getTime()) break
              const line = loan.schedule[loan.paidMonths]!
              const entry = yield* postEntry({
                id: crypto.randomUUID(),
                date: due,
                description: `Loan repayment: ${loan.name} (month ${line.month})`,
                postings: [
                  { accountId: loan.liabilityAccountId, amount: line.capital },
                  { accountId: loan.interestAccountId, amount: line.interest },
                  { accountId: loan.assetAccountId, amount: Amount.negate(Amount.sum(line.capital, line.interest)) }
                ]
              })
              created.push(entry)
              loan = { ...loan, paidMonths: loan.paidMonths + 1 }
              yield* Ref.update(loans, (list) => list.map((x) => (x.id === loan.id ? loan : x)))
            }
          }
          return { processed: created.length, entries: created }
        })

      // One budget per category: setting a budget for an existing category
      // replaces its amount.
      const setBudget = (input: NewBudget): Effect.Effect<Budget, UnknownCategory | InvalidBudget> =>
        Effect.gen(function*() {
          const cats = yield* Ref.get(categories)
          if (!cats.some((c) => c.id === input.categoryId)) {
            return yield* new UnknownCategory({ categoryId: input.categoryId })
          }
          if (Amount.format(input.amount).startsWith("-") || Amount.isZero(input.amount)) {
            return yield* new InvalidBudget({ reason: "budget amount must be positive" })
          }
          const existing = (yield* Ref.get(budgets)).find((b) => b.categoryId === input.categoryId)
          const budget: Budget = existing !== undefined
            ? { ...existing, amount: input.amount }
            : { id: crypto.randomUUID(), categoryId: input.categoryId, amount: input.amount }
          yield* Ref.update(budgets, (list) => {
            const idx = list.findIndex((b) => b.categoryId === input.categoryId)
            return idx === -1 ? [...list, budget] : list.map((b, i) => (i === idx ? budget : b))
          })
          return budget
        })

      const listBudgets = Ref.get(budgets)

      // Spending per account for one month is computed by COBOL; the budget
      // status maps category accounts to their budgets.
      const budgetStatus = (month: string): Effect.Effect<ReadonlyArray<BudgetStatus>, CobolError> =>
        Effect.gen(function*() {
          const all = yield* Ref.get(entries)
          const csv = all
            .flatMap((entry) =>
              entry.postings.map(
                (p) => `P,${p.accountId},${Amount.format(p.amount)},${entry.date.toISOString().slice(0, 10)}`
              )
            )
            .join("\n")
          const spentByAccount = new Map(
            (yield* cobol.spendingFromCsv(csv, month)).map((s) => [s.accountId, s.balance])
          )
          const cats = yield* Ref.get(categories)
          const allBudgets = yield* Ref.get(budgets)
          return allBudgets.map((budget) => {
            const category = cats.find((c) => c.id === budget.categoryId)
            const spent = spentByAccount.get(category?.accountId ?? "") ?? Amount.zero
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

      // Spending per category for one month (COBOL), expenses only.
      const spendingByCategory = (month: string): Effect.Effect<ReadonlyArray<CategoryTotal>, CobolError> =>
        Effect.gen(function*() {
          const all = yield* Ref.get(entries)
          const csv = all
            .flatMap((entry) =>
              entry.postings.map(
                (p) => `P,${p.accountId},${Amount.format(p.amount)},${entry.date.toISOString().slice(0, 10)}`
              )
            )
            .join("\n")
          const spentByAccount = new Map(
            (yield* cobol.spendingFromCsv(csv, month)).map((s) => [s.accountId, s.balance])
          )
          const cats = yield* Ref.get(categories)
          return cats
            .map((c) => ({
              categoryId: c.id,
              name: c.name,
              total: spentByAccount.get(c.accountId) ?? Amount.zero
            }))
            .filter((c) => !Amount.isZero(c.total))
            .sort((a, b) => Amount.format(b.total).localeCompare(Amount.format(a.total)))
        })

      // The financial overview: totals by account type and net worth are
      // computed by COBOL; per-category totals come from the balances.
      const summary = Effect.gen(function*() {
        const accts = yield* Ref.get(accounts)
        const all = yield* Ref.get(entries)
        const postings = all.flatMap((entry) => entry.postings)
        const ledgerFile = [
          ...accts.map((a) => `A,${a.id},${a.type}`),
          ...postings.map((p) => `P,${p.accountId},${Amount.format(p.amount)}`)
        ].join("\n")
        const totals = yield* cobol.summary(ledgerFile)
        const byAccount = new Map(
          (yield* cobol.balancesFromCsv(
            postings.map((p) => `${p.accountId},${Amount.format(p.amount)},1`).join("\n")
          )).map((b) => [b.accountId, b.balance])
        )
        const cats = yield* Ref.get(categories)
        const byCategory = cats.map((c) => ({
          categoryId: c.id,
          name: c.name,
          total: byAccount.get(c.accountId) ?? Amount.zero
        }))
        return { ...totals, byCategory }
      })

      return Ledger.of({ workspace, createAccount, listAccounts, createCategory, listCategories, post, reverse, importCsv, listEntries, reconcile, unreconcile, reconciliation, addRecurring, listRecurring, processRecurring, forecast, createLoan, listLoans, processLoans, setBudget, listBudgets, budgetStatus, spendingByCategory, balances, summary })
  })

  static readonly layerMemory = Layer.effect(Ledger, Ledger.makeMemory()).pipe(
    Layer.provide(Cobol.layer)
  )
}

