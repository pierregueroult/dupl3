import { Array as Arr, Context, Effect, Layer } from "effect"
import { Account, Currency, NewAccount, UnknownAccount } from "./Account.ts"
import * as Amount from "./Amount.ts"
import { Budget, BudgetStatus, InvalidBudget, NewBudget } from "./Budget.ts"
import { Category, DuplicateCategory, NewCategory, UnknownCategory } from "./Category.ts"
import { Cobol, CobolError } from "./Cobol.ts"
import { CsvImportError, parseImportEntries } from "./Csv.ts"
import { formatIsoDay } from "./Day.ts"
import { EntryStatus, InvalidEntry, JournalEntry, NewEntry, UnbalancedEntry, UnknownEntry } from "./Entry.ts"
import type { LedgerRepository, PostingRecord } from "./LedgerRepository.ts"
import { InvalidLoan, Loan, NewLoan, installmentDueDate, installmentKey, validateNewLoan } from "./Loan.ts"
import { makeMemoryRepository } from "./MemoryRepository.ts"
import {
  InvalidRecurring,
  NewRecurringPayment,
  RecurringPayment,
  advanceMonth,
  nextOccurrence,
  occurrenceKey
} from "./Recurring.ts"
import type {
  AccountBalance,
  AccountForecast,
  CategoryTotal,
  LedgerSummary,
  PostedEntries,
  ReconciliationStatus
} from "./Reports.ts"
import type { Workspace } from "./Workspace.ts"

export type PostError = UnbalancedEntry | InvalidEntry | UnknownAccount | UnknownCategory | CobolError


// Inputs of the COBOL programs, built from the stored postings.
const balancesCsv = (postings: ReadonlyArray<PostingRecord>): string =>
  postings.map((p) => `${p.accountId},${Amount.format(p.amount)},${p.reconciled ? "1" : "0"}`).join("\n")
const datedPostingsCsv = (postings: ReadonlyArray<PostingRecord>): string =>
  postings.map((p) => `P,${p.accountId},${Amount.format(p.amount)},${formatIsoDay(p.date)}`).join("\n")

// The double-entry journal of one workspace. Posted entries are immutable: a
// correction is a new entry with `reverses` pointing at the original.
export class Ledger extends Context.Service<Ledger, {
  readonly workspace: Workspace
  readonly createAccount: (input: NewAccount) => Effect.Effect<Account>
  readonly listAccounts: Effect.Effect<ReadonlyArray<Account>>
  readonly createCategory: (input: NewCategory) => Effect.Effect<Category, DuplicateCategory>
  readonly listCategories: Effect.Effect<ReadonlyArray<Category>>
  // Idempotent with `idempotencyKey`: the same key returns the first entry.
  readonly post: (entry: NewEntry) => Effect.Effect<JournalEntry, PostError>
  // A new entry with negated postings and `reverses` set. Idempotent:
  // reversing twice returns the same reversal entry.
  readonly reverse: (entryId: string) => Effect.Effect<JournalEntry, UnknownEntry | PostError>
  // Bank statement rows `date,description,amount[,category]`, all or nothing.
  readonly importCsv: (input: {
    readonly accountId: string
    readonly csv: string
  }) => Effect.Effect<PostedEntries, PostError | CsvImportError>
  readonly listEntries: Effect.Effect<ReadonlyArray<EntryStatus>>
  readonly reconcile: (entryId: string) => Effect.Effect<void, UnknownEntry>
  readonly unreconcile: (entryId: string) => Effect.Effect<void, UnknownEntry>
  readonly reconciliation: (accountId: string) => Effect.Effect<ReconciliationStatus, UnknownAccount | CobolError>
  readonly addRecurring: (
    input: NewRecurringPayment
  ) => Effect.Effect<RecurringPayment, UnknownAccount | UnknownCategory | InvalidRecurring>
  readonly listRecurring: Effect.Effect<ReadonlyArray<RecurringPayment>>
  // Posts every due occurrence once, whatever the number of concurrent runs.
  readonly processRecurring: (now?: Date) => Effect.Effect<PostedEntries, PostError>
  readonly forecast: (until: Date) => Effect.Effect<ReadonlyArray<AccountForecast>, CobolError>
  readonly createLoan: (input: NewLoan) => Effect.Effect<Loan, InvalidLoan | PostError>
  readonly listLoans: Effect.Effect<ReadonlyArray<Loan>>
  // Posts every due installment once, whatever the number of concurrent runs.
  readonly processLoans: (now?: Date) => Effect.Effect<PostedEntries, PostError>
  readonly setBudget: (input: NewBudget) => Effect.Effect<Budget, UnknownCategory | InvalidBudget>
  readonly listBudgets: Effect.Effect<ReadonlyArray<Budget>>
  readonly budgetStatus: (month: string) => Effect.Effect<ReadonlyArray<BudgetStatus>, CobolError>
  readonly spendingByCategory: (month: string) => Effect.Effect<ReadonlyArray<CategoryTotal>, CobolError>
  readonly balances: Effect.Effect<ReadonlyArray<AccountBalance>, CobolError>
  readonly summary: Effect.Effect<LedgerSummary, CobolError>
}>()("dupl3/Ledger") {
  // The ledger's rules, once, over any storage. In-memory and PostgreSQL
  // differ only by the repository they pass.
  static readonly make = (repository: LedgerRepository) =>
    Effect.gen(function*() {
      const cobol = yield* Cobol

      const createAccount = (input: NewAccount): Effect.Effect<Account> =>
        Effect.gen(function*() {
          const account: Account = { id: crypto.randomUUID(), ...input }
          yield* repository.insertAccount(account)
          return account
        })

      const createCategory = (input: NewCategory): Effect.Effect<Category, DuplicateCategory> =>
        Effect.gen(function*() {
          const accountId = crypto.randomUUID()
          const { category, created } = yield* repository.insertCategory(
            { id: crypto.randomUUID(), name: input.name, accountId },
            { id: accountId, name: input.name, type: input.accountType, currency: input.currency }
          )
          if (!created) return yield* new DuplicateCategory({ name: input.name })
          return category
        })

      // Finds a category by name, creating it (with its backing account) when
      // it does not exist yet.
      const findOrCreateCategory = (name: string, accountType: "Expense" | "Income", currency: Currency) =>
        Effect.gen(function*() {
          const accountId = crypto.randomUUID()
          const { category } = yield* repository.insertCategory(
            { id: crypto.randomUUID(), name, accountId },
            { id: accountId, name, type: accountType, currency }
          )
          return category
        })

      const requireAccount = (accountId: string): Effect.Effect<Account, UnknownAccount> =>
        Effect.flatMap(repository.listAccounts, (accounts) => {
          const account = accounts.find((a) => a.id === accountId)
          return account !== undefined ? Effect.succeed(account) : Effect.fail(new UnknownAccount({ accountId }))
        })

      const requireCategory = (categoryId: string): Effect.Effect<Category, UnknownCategory> =>
        Effect.flatMap(repository.listCategories, (categories) => {
          const category = categories.find((c) => c.id === categoryId)
          return category !== undefined ? Effect.succeed(category) : Effect.fail(new UnknownCategory({ categoryId }))
        })

      // Checks an entry without writing it: structure and references first,
      // then balance, amount syntax/scale and overflow by validate.cob.
      const validateEntry = (entry: JournalEntry): Effect.Effect<void, PostError> =>
        Effect.gen(function*() {
          if (entry.postings.length < 2) {
            return yield* new InvalidEntry({ entryId: entry.id, reason: "an entry needs at least two postings" })
          }
          if (new Set(entry.postings.map((p) => p.accountId)).size !== entry.postings.length) {
            return yield* new InvalidEntry({ entryId: entry.id, reason: "an account may appear only once per entry" })
          }
          const known = new Set((yield* repository.listAccounts).map((a) => a.id))
          const unknown = entry.postings.find((p) => !known.has(p.accountId))
          if (unknown !== undefined) return yield* new UnknownAccount({ accountId: unknown.accountId })
          if (entry.categoryId !== undefined) yield* requireCategory(entry.categoryId)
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
        })

      const storeEntry = (entry: JournalEntry) =>
        Effect.map(repository.insertEntries([entry]), (stored) => stored[0] ?? entry)

      const post = (input: NewEntry): Effect.Effect<JournalEntry, PostError> =>
        Effect.gen(function*() {
          if (input.idempotencyKey !== undefined) {
            const existing = yield* repository.findByIdempotencyKey(input.idempotencyKey)
            if (existing !== undefined) return existing
          }
          const entry: JournalEntry = { id: crypto.randomUUID(), ...input }
          yield* validateEntry(entry)
          return yield* storeEntry(entry)
        })

      const reverse = (entryId: string): Effect.Effect<JournalEntry, UnknownEntry | PostError> =>
        Effect.gen(function*() {
          const original = yield* repository.findEntry(entryId)
          if (original === undefined) return yield* new UnknownEntry({ entryId })
          const existing = yield* repository.findReversalOf(entryId)
          if (existing !== undefined) return existing
          const reversal: JournalEntry = {
            id: crypto.randomUUID(),
            date: new Date(),
            description: `Reversal: ${original.description}`,
            postings: original.postings.map((p) => ({ accountId: p.accountId, amount: Amount.negate(p.amount) })),
            ...(original.categoryId !== undefined ? { categoryId: original.categoryId } : {}),
            reverses: entryId
          }
          yield* validateEntry(reversal)
          return yield* storeEntry(reversal)
        })

      // One statement row becomes one balanced entry: the account moves by
      // `amount`, the category's account by `-amount`. Every row is parsed and
      // validated before anything is stored.
      const importCsv = (input: { readonly accountId: string; readonly csv: string }) =>
        Effect.gen(function*() {
          const rows = parseImportEntries(input.csv)
          if (rows instanceof CsvImportError) return yield* rows
          yield* requireAccount(input.accountId)
          const prepared: JournalEntry[] = []
          for (const row of rows) {
            const category = yield* findOrCreateCategory(
              row.category,
              Amount.isNegative(row.amount) ? "Expense" : "Income",
              "EUR"
            )
            const entry: JournalEntry = {
              id: crypto.randomUUID(),
              date: row.date,
              description: row.description,
              postings: [
                { accountId: input.accountId, amount: row.amount },
                { accountId: category.accountId, amount: Amount.negate(row.amount) }
              ],
              categoryId: category.id
            }
            yield* validateEntry(entry)
            prepared.push(entry)
          }
          const stored = Arr.isReadonlyArrayNonEmpty(prepared) ? yield* repository.insertEntries(prepared) : []
          return { count: stored.length, entries: stored }
        })

      const setReconciled = (entryId: string, reconciled: boolean): Effect.Effect<void, UnknownEntry> =>
        Effect.flatMap(
          repository.setReconciled(entryId, reconciled),
          (found) => (found ? Effect.void : Effect.fail(new UnknownEntry({ entryId })))
        )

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

      const addRecurring = (input: NewRecurringPayment) =>
        Effect.gen(function*() {
          yield* requireAccount(input.accountId)
          yield* requireCategory(input.categoryId)
          if (Amount.isZero(input.amount)) return yield* new InvalidRecurring({ reason: "amount must be non-zero" })
          const payment: RecurringPayment = {
            id: crypto.randomUUID(),
            ...input,
            nextDate: nextOccurrence(input.dayOfMonth, new Date())
          }
          yield* repository.insertRecurring(payment)
          return payment
        })

      // One entry per due date (nextDate <= now). Each occurrence carries its
      // own idempotency key, so concurrent runs never post it twice.
      const processRecurring = (now: Date = new Date()) =>
        Effect.gen(function*() {
          const payments = yield* repository.listRecurring
          const categories = new Map((yield* repository.listCategories).map((c) => [c.id, c]))
          const created: JournalEntry[] = []
          for (const payment of payments) {
            const category = categories.get(payment.categoryId)
            if (category === undefined) continue
            let due = payment.nextDate
            while (due.getTime() <= now.getTime()) {
              const entry: JournalEntry = {
                id: crypto.randomUUID(),
                date: due,
                description: payment.description,
                postings: [
                  { accountId: payment.accountId, amount: payment.amount },
                  { accountId: category.accountId, amount: Amount.negate(payment.amount) }
                ],
                categoryId: payment.categoryId,
                idempotencyKey: occurrenceKey(payment.id, due)
              }
              yield* validateEntry(entry)
              const following = advanceMonth(due, payment.dayOfMonth)
              const stored = yield* repository.recordOccurrence(entry, payment.id, following)
              if (stored.id === entry.id) created.push(stored)
              due = following
            }
          }
          return { count: created.length, entries: created }
        })

      // Recurring payments projected month by month by COBOL, cumulated from
      // each account's current balance.
      const forecast = (until: Date) =>
        Effect.gen(function*() {
          const payments = yield* repository.listRecurring
          const accounts = yield* repository.listAccounts
          const csv = payments
            .map((r) => `R,${r.accountId},${Amount.format(r.amount)},${r.dayOfMonth},${formatIsoDay(r.nextDate)}`)
            .join("\n")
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

      // A loan: validated and amortized by COBOL first, then its liability
      // account, schedule and drawing entry (+principal on the asset account,
      // -principal on the liability) are stored together.
      const createLoan = (input: NewLoan) =>
        Effect.gen(function*() {
          const asset = yield* requireAccount(input.accountId)
          const invalid = validateNewLoan(input)
          if (invalid !== undefined) return yield* invalid
          const schedule = yield* cobol.amortize(Amount.format(input.principal), Amount.format(input.annualRate), input.months)
          const interestCategory = yield* findOrCreateCategory("Loan interest", "Expense", asset.currency)
          const liabilityAccount: Account = {
            id: crypto.randomUUID(),
            name: `Loan: ${input.name}`,
            type: "Liability",
            currency: asset.currency
          }
          const loan: Loan = {
            id: crypto.randomUUID(),
            name: input.name,
            assetAccountId: asset.id,
            liabilityAccountId: liabilityAccount.id,
            interestAccountId: interestCategory.accountId,
            principal: input.principal,
            annualRate: input.annualRate,
            months: input.months,
            startDate: new Date(),
            schedule,
            paidMonths: 0
          }
          const drawing: JournalEntry = {
            id: crypto.randomUUID(),
            date: loan.startDate,
            description: `Loan drawn: ${input.name}`,
            postings: [
              { accountId: asset.id, amount: input.principal },
              { accountId: liabilityAccount.id, amount: Amount.negate(input.principal) }
            ]
          }
          // The liability account does not exist yet: validate the drawing's
          // amounts and balance directly with COBOL.
          const validation = yield* cobol.validateEntry({
            id: drawing.id,
            postings: drawing.postings.map((p) => ({ accountId: p.accountId, amount: Amount.format(p.amount) }))
          })
          if (validation.status !== "OK") {
            return yield* new InvalidLoan({ reason: validation.reason ?? validation.status })
          }
          yield* repository.insertLoan(loan, liabilityAccount, drawing)
          return loan
        })

      // One entry per due installment (monthly from the drawing date). Each
      // installment carries its own idempotency key.
      const processLoans = (now: Date = new Date()) =>
        Effect.gen(function*() {
          const loans = yield* repository.listLoans
          const created: JournalEntry[] = []
          for (const loan of loans) {
            for (let installment = loan.paidMonths + 1; installment <= loan.months; installment++) {
              const due = installmentDueDate(loan.startDate, installment)
              const line = loan.schedule[installment - 1]
              if (due.getTime() > now.getTime() || line === undefined) break
              const entry: JournalEntry = {
                id: crypto.randomUUID(),
                date: due,
                description: `Loan repayment: ${loan.name} (month ${line.month})`,
                postings: [
                  { accountId: loan.liabilityAccountId, amount: line.capital },
                  { accountId: loan.interestAccountId, amount: line.interest },
                  { accountId: loan.assetAccountId, amount: Amount.negate(Amount.sum(line.capital, line.interest)) }
                ],
                idempotencyKey: installmentKey(loan.id, installment)
              }
              yield* validateEntry(entry)
              const stored = yield* repository.recordInstallment(entry, loan.id, installment)
              if (stored.id === entry.id) created.push(stored)
            }
          }
          return { count: created.length, entries: created }
        })

      const setBudget = (input: NewBudget) =>
        Effect.gen(function*() {
          yield* requireCategory(input.categoryId)
          if (!Amount.isPositive(input.amount)) {
            return yield* new InvalidBudget({ reason: "budget amount must be positive" })
          }
          return yield* repository.upsertBudget({ id: crypto.randomUUID(), ...input })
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

      return Ledger.of({
        workspace: repository.workspace,
        createAccount,
        listAccounts: repository.listAccounts,
        createCategory,
        listCategories: repository.listCategories,
        post,
        reverse,
        importCsv,
        listEntries: repository.listEntries,
        reconcile: (entryId) => setReconciled(entryId, true),
        unreconcile: (entryId) => setReconciled(entryId, false),
        reconciliation,
        addRecurring,
        listRecurring: repository.listRecurring,
        processRecurring,
        forecast,
        createLoan,
        listLoans: repository.listLoans,
        processLoans,
        setBudget,
        listBudgets: repository.listBudgets,
        budgetStatus,
        spendingByCategory,
        balances,
        summary
      })
    })

  // One in-memory ledger (tests).
  static readonly makeMemory = (workspace: Workspace = { id: "memory", name: "In-memory workspace" }) =>
    Effect.flatMap(makeMemoryRepository(workspace), Ledger.make)

  static readonly layerMemory = Layer.effect(Ledger, Ledger.makeMemory()).pipe(Layer.provide(Cobol.layer))
}
