import { Array as Arr, Context, Effect, Layer } from "effect"
import { Account, Currency, NewAccount, UnknownAccount } from "./Account.ts"
import * as Amount from "./Amount.ts"
import { Budget, BudgetStatus, InvalidBudget, NewBudget, UnknownBudget } from "./Budget.ts"
import { Category, DuplicateCategory, NewCategory, UnknownCategory } from "./Category.ts"
import { Cobol, CobolError } from "./Cobol.ts"
import { formatIsoDay } from "./Day.ts"
import { EntryStatus, InvalidEntry, JournalEntry, NewEntry, UnbalancedEntry, UnknownEntry } from "./Entry.ts"
import type { LedgerRepository, PostingRecord } from "./LedgerRepository.ts"
import { InvalidLoan, Loan, NewLoan, installmentDueDate, installmentKey, validateNewLoan } from "./Loan.ts"
import { makeMemoryRepository } from "./MemoryRepository.ts"
import {
  InvalidRecurring,
  NewRecurringPayment,
  UnknownRecurring,
  RecurringPayment,
  advanceMonth,
  nextOccurrence,
  occurrenceKey
} from "./Recurring.ts"
import { CategoryRule, InvalidRule, MIN_PATTERN_LENGTH, NewCategoryRule, UnknownRule, matchKey, ruleMatcher } from "./Rule.ts"
import {
  CsvImportError,
  type StatementFormat,
  type StatementRow,
  UnreadableStatement,
  detectFormat,
  readStatement,
  rowKeys
} from "./Statement.ts"
import {
  type AccountBalance,
  type AccountForecast,
  type CategoryTotal,
  IMPORT_PREVIEW_ROWS,
  type ImportPreview,
  type ImportedStatement,
  type LedgerSummary,
  type PostedEntries,
  type ReconciliationStatus,
  type TrialBalance
} from "./Reports.ts"
import type { Workspace } from "./Workspace.ts"

export interface StatementInput {
  readonly accountId: string
  readonly csv: string
  readonly format?: StatementFormat | undefined
}

// The rows of a statement, read with the given or the detected format.
const statementOf = (input: StatementInput) => {
  const format = input.format ?? detectFormat(input.csv)
  if (format instanceof UnreadableStatement) return new CsvImportError({ line: 0, reason: format.reason })
  const statement = readStatement(input.csv, format)
  return statement instanceof CsvImportError ? statement : { format, ...statement }
}

const UNCATEGORIZED = "Uncategorized"

export type PostError = UnbalancedEntry | InvalidEntry | UnknownAccount | UnknownCategory | CobolError


// Dated movements (`E,accountId,amount,date` forecast lines) of the
// installments of a loan that are not posted yet and fall due by `until`:
// the payment leaves the asset account, the capital reduces the debt and the
// interest is an expense.
export const loanMovements = (loan: Loan, until: Date): ReadonlyArray<string> =>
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
  // A bank statement, read with `format` (detected when omitted), all or
  // nothing. Rows already imported on the account are skipped.
  readonly importCsv: (input: StatementInput) => Effect.Effect<ImportedStatement, PostError | CsvImportError>
  // What `importCsv` would do with the same input, without writing.
  readonly previewImport: (input: StatementInput) => Effect.Effect<ImportPreview, UnknownAccount | CsvImportError>
  readonly listEntries: Effect.Effect<ReadonlyArray<EntryStatus>>
  readonly reconcile: (entryId: string) => Effect.Effect<void, UnknownEntry>
  readonly unreconcile: (entryId: string) => Effect.Effect<void, UnknownEntry>
  readonly reconciliation: (accountId: string) => Effect.Effect<ReconciliationStatus, UnknownAccount | CobolError>
  readonly addRecurring: (
    input: NewRecurringPayment
  ) => Effect.Effect<RecurringPayment, UnknownAccount | UnknownCategory | InvalidRecurring>
  readonly listRecurring: Effect.Effect<ReadonlyArray<RecurringPayment>>
  // Stops a recurring payment; the entries it already posted stay.
  readonly removeRecurring: (paymentId: string) => Effect.Effect<void, UnknownRecurring>
  // Posts every due occurrence once, whatever the number of concurrent runs.
  readonly processRecurring: (now?: Date) => Effect.Effect<PostedEntries, PostError>
  readonly forecast: (until: Date) => Effect.Effect<ReadonlyArray<AccountForecast>, CobolError>
  readonly createLoan: (input: NewLoan) => Effect.Effect<Loan, InvalidLoan | PostError>
  readonly listLoans: Effect.Effect<ReadonlyArray<Loan>>
  // Posts every due installment once, whatever the number of concurrent runs.
  readonly processLoans: (now?: Date) => Effect.Effect<PostedEntries, PostError>
  readonly setBudget: (input: NewBudget) => Effect.Effect<Budget, UnknownCategory | InvalidBudget>
  readonly listBudgets: Effect.Effect<ReadonlyArray<Budget>>
  readonly removeBudget: (budgetId: string) => Effect.Effect<void, UnknownBudget>
  // Sets the category of a pattern; setting a pattern again replaces it.
  readonly setRule: (input: NewCategoryRule) => Effect.Effect<CategoryRule, UnknownCategory | InvalidRule>
  readonly listRules: Effect.Effect<ReadonlyArray<CategoryRule>>
  readonly removeRule: (ruleId: string) => Effect.Effect<void, UnknownRule>
  readonly budgetStatus: (month: string) => Effect.Effect<ReadonlyArray<BudgetStatus>, CobolError>
  readonly spendingByCategory: (month: string) => Effect.Effect<ReadonlyArray<CategoryTotal>, CobolError>
  readonly balances: Effect.Effect<ReadonlyArray<AccountBalance>, CobolError>
  readonly summary: Effect.Effect<LedgerSummary, CobolError>
  readonly trialBalance: Effect.Effect<TrialBalance, CobolError>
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

      // Structure and references of one entry, against known ids.
      const checkStructure = (
        entry: JournalEntry,
        accountIds: ReadonlySet<string>,
        categoryIds: ReadonlySet<string>
      ): InvalidEntry | UnknownAccount | UnknownCategory | undefined => {
        if (entry.postings.length < 2) {
          return new InvalidEntry({ entryId: entry.id, reason: "an entry needs at least two postings" })
        }
        if (new Set(entry.postings.map((p) => p.accountId)).size !== entry.postings.length) {
          return new InvalidEntry({ entryId: entry.id, reason: "an account may appear only once per entry" })
        }
        const unknown = entry.postings.find((p) => !accountIds.has(p.accountId))
        if (unknown !== undefined) return new UnknownAccount({ accountId: unknown.accountId })
        if (entry.categoryId !== undefined && !categoryIds.has(entry.categoryId)) {
          return new UnknownCategory({ categoryId: entry.categoryId })
        }
        return undefined
      }

      // Checks entries without writing them: structure and references in
      // TypeScript, then balance, amount syntax/scale and overflow of every
      // entry in a single validate.cob run. The first invalid entry fails.
      const validateAgainst = (
        entries: ReadonlyArray<JournalEntry>,
        accountIds: ReadonlySet<string>,
        categoryIds: ReadonlySet<string>
      ): Effect.Effect<void, PostError> =>
        Effect.gen(function*() {
          for (const entry of entries) {
            const invalid = checkStructure(entry, accountIds, categoryIds)
            if (invalid !== undefined) return yield* invalid
          }
          const results = yield* cobol.validateEntries(entries.map((entry) => ({
            id: entry.id,
            postings: entry.postings.map((p) => ({ accountId: p.accountId, amount: Amount.format(p.amount) }))
          })))
          for (const [i, validation] of results.entries()) {
            const entry = entries[i]!
            if (validation.status === "UNBALANCED") {
              return yield* new UnbalancedEntry({
                entryId: entry.id,
                difference: validation.difference ?? Amount.format(Amount.sumAll(entry.postings.map((p) => p.amount)))
              })
            }
            if (validation.status !== "OK") {
              return yield* new InvalidEntry({ entryId: entry.id, reason: validation.reason ?? validation.status })
            }
          }
        })

      const validateEntry = (entry: JournalEntry): Effect.Effect<void, PostError> =>
        Effect.gen(function*() {
          const accountIds = new Set((yield* repository.listAccounts).map((a) => a.id))
          const categoryIds = new Set((yield* repository.listCategories).map((c) => c.id))
          return yield* validateAgainst([entry], accountIds, categoryIds)
        })

      // Validates every pending entry in one COBOL run, then records them in
      // order. Only the entries this call created are reported: a concurrent
      // run that recorded the same occurrence first returns its own entry.
      const recordValidated = <T extends { readonly entry: JournalEntry }>(
        pending: ReadonlyArray<T>,
        record: (item: T) => Effect.Effect<JournalEntry>
      ): Effect.Effect<PostedEntries, PostError> =>
        Effect.gen(function*() {
          if (pending.length === 0) return { count: 0, entries: [] }
          const accountIds = new Set((yield* repository.listAccounts).map((a) => a.id))
          const categoryIds = new Set((yield* repository.listCategories).map((c) => c.id))
          yield* validateAgainst(pending.map((p) => p.entry), accountIds, categoryIds)
          const created: JournalEntry[] = []
          for (const item of pending) {
            const stored = yield* record(item)
            if (stored.id === item.entry.id) created.push(stored)
          }
          return { count: created.length, entries: created }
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

      // The statement's rows with their idempotency keys, split into the
      // ones already imported on the account and the new ones.
      const sortRows = (accountId: string, rows: ReadonlyArray<StatementRow>) => {
        const keys = rowKeys(accountId, rows)
        return Effect.map(repository.findTakenKeys(keys), (taken) =>
          rows.map((row, i) => ({ row, key: keys[i]!, alreadyImported: taken.has(keys[i]!) })))
      }

      // The category name of each row: the statement's own category column
      // first, then the rules on the description, else Uncategorized.
      const categoryNamer = Effect.gen(function*() {
        const rules = yield* repository.listRules
        const categories = yield* repository.listCategories
        const names = new Map(categories.map((c) => [c.id, c.name]))
        const named = rules.flatMap((rule) => {
          const name = names.get(rule.categoryId)
          return name === undefined ? [] : [{ ...rule, name }]
        })
        const match = ruleMatcher(named)
        return (row: StatementRow): string => row.category ?? match(row.description)?.name ?? UNCATEGORIZED
      })

      const previewImport = (input: StatementInput) =>
        Effect.gen(function*() {
          const statement = statementOf(input)
          if (statement instanceof CsvImportError) return yield* statement
          yield* requireAccount(input.accountId)
          const sorted = yield* sortRows(input.accountId, statement.rows)
          const categoryOf = yield* categoryNamer
          return {
            format: statement.format,
            columns: statement.columns,
            rows: sorted.slice(0, IMPORT_PREVIEW_ROWS).map(({ row, alreadyImported }) => ({
              line: row.line,
              date: row.date,
              description: row.description,
              amount: row.amount,
              category: categoryOf(row),
              alreadyImported
            })),
            total: sorted.length,
            alreadyImported: sorted.filter((s) => s.alreadyImported).length
          }
        })

      // One statement row becomes one balanced entry: the account moves by
      // `amount`, the category's account by `-amount`. Every row is read and
      // validated before anything is stored. Each row carries an idempotency
      // key derived from its content, so importing an overlapping statement
      // again, even concurrently, posts only the rows not imported yet.
      const importCsv = (input: StatementInput) =>
        Effect.gen(function*() {
          const statement = statementOf(input)
          if (statement instanceof CsvImportError) return yield* statement
          const account = yield* requireAccount(input.accountId)
          const sorted = yield* sortRows(account.id, statement.rows)
          const fresh = sorted.filter((s) => !s.alreadyImported)
          const skipped = sorted.length - fresh.length
          if (fresh.length === 0) return { count: 0, entries: [], skipped }
          const categoryOf = yield* categoryNamer
          const accounts = yield* repository.listAccounts
          const categories = yield* repository.listCategories
          // Categories are matched by name, case-insensitively. Missing ones
          // are only planned here: nothing is written before every row is valid.
          const byName = new Map(categories.map((c) => [c.name.toLowerCase(), c]))
          const planned = new Map<string, { readonly category: Category; readonly account: Account }>()
          const categoryFor = (name: string, amount: Amount.Amount): Category => {
            const key = name.toLowerCase()
            const known = byName.get(key) ?? planned.get(key)?.category
            if (known !== undefined) return known
            const accountId = crypto.randomUUID()
            const category: Category = { id: crypto.randomUUID(), name, accountId }
            planned.set(key, {
              category,
              account: { id: accountId, name, type: Amount.isNegative(amount) ? "Expense" : "Income", currency: account.currency }
            })
            return category
          }
          const entries = fresh.map(({ row, key }): JournalEntry => {
            const category = categoryFor(categoryOf(row), row.amount)
            return {
              id: crypto.randomUUID(),
              date: row.date,
              description: row.description,
              postings: [
                { accountId: account.id, amount: row.amount },
                { accountId: category.accountId, amount: Amount.negate(row.amount) }
              ],
              categoryId: category.id,
              idempotencyKey: key
            }
          })
          const plannedList = [...planned.values()]
          yield* validateAgainst(
            entries,
            new Set([...accounts.map((a) => a.id), ...plannedList.map((p) => p.account.id)]),
            new Set([...categories.map((c) => c.id), ...plannedList.map((p) => p.category.id)])
          )
          // A concurrent request may have created a category with the same
          // name meanwhile: the stored one is used instead of the planned one.
          const replaced = new Map<string, Category>()
          for (const { category, account: categoryAccount } of plannedList) {
            const stored = (yield* repository.insertCategory(category, categoryAccount)).category
            if (stored.id !== category.id) replaced.set(category.id, stored)
          }
          const finalEntries = entries.map((entry) => {
            const stored = entry.categoryId !== undefined ? replaced.get(entry.categoryId) : undefined
            if (stored === undefined) return entry
            const plannedAccountId = entry.postings[1]!.accountId
            return {
              ...entry,
              categoryId: stored.id,
              postings: entry.postings.map((p) => p.accountId === plannedAccountId ? { ...p, accountId: stored.accountId } : p)
            }
          })
          const stored = Arr.isReadonlyArrayNonEmpty(finalEntries) ? yield* repository.insertEntries(finalEntries) : []
          // A concurrent import of the same rows stored them first: those
          // come back as the entries already stored and count as skipped.
          const created = stored.filter((entry, i) => entry.id === finalEntries[i]!.id)
          return { count: created.length, entries: created, skipped: skipped + stored.length - created.length }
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

      // Money moves on a bank account or a debt, so never on the category's own
      // (expense or income) account: such a payment would post two postings on
      // one account and block every due occurrence processed with it.
      const addRecurring = (input: NewRecurringPayment) =>
        Effect.gen(function*() {
          const account = yield* requireAccount(input.accountId)
          yield* requireCategory(input.categoryId)
          if (account.type !== "Asset" && account.type !== "Liability") {
            return yield* new InvalidRecurring({ reason: "a recurring payment moves money on a bank account or a debt" })
          }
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
      // Every due occurrence is built, then all of them are validated in one
      // validate.cob run, then recorded one by one (each write also moves the
      // payment's next date, so a crash in the middle resumes where it was).
      const processRecurring = (now: Date = new Date()) =>
        Effect.gen(function*() {
          const payments = yield* repository.listRecurring
          const categories = new Map((yield* repository.listCategories).map((c) => [c.id, c]))
          const due: Array<{ readonly entry: JournalEntry; readonly paymentId: string; readonly following: Date }> = []
          for (const payment of payments) {
            const category = categories.get(payment.categoryId)
            if (category === undefined) continue
            let date = payment.nextDate
            while (date.getTime() <= now.getTime()) {
              const following = advanceMonth(date, payment.dayOfMonth)
              due.push({
                paymentId: payment.id,
                following,
                entry: {
                  id: crypto.randomUUID(),
                  date,
                  description: payment.description,
                  postings: [
                    { accountId: payment.accountId, amount: payment.amount },
                    { accountId: category.accountId, amount: Amount.negate(payment.amount) }
                  ],
                  categoryId: payment.categoryId,
                  idempotencyKey: occurrenceKey(payment.id, date)
                }
              })
              date = following
            }
          }
          return yield* recordValidated(due, ({ entry, paymentId, following }) =>
            repository.recordOccurrence(entry, paymentId, following))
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

      // A loan: validated and amortized by COBOL first, then its liability
      // account, schedule and drawing entry (+principal on the asset account,
      // -principal on the liability) are stored together.
      const createLoan = (input: NewLoan) =>
        Effect.gen(function*() {
          const asset = yield* requireAccount(input.accountId)
          // The borrowed money lands on a bank account.
          if (asset.type !== "Asset") {
            return yield* new InvalidLoan({ reason: "a loan is paid into a bank account" })
          }
          const invalid = validateNewLoan(input)
          if (invalid !== undefined) return yield* invalid
          const schedule = yield* cobol.amortize(Amount.format(input.principal), Amount.format(input.annualRate), input.months)
          // A huge principal at an extreme rate gives installments beyond what
          // an Amount (and a posting) can hold: refuse the loan up front.
          if (schedule.some((line) => !Amount.isValidMoney(line.payment) || !Amount.isValidMoney(line.interest))) {
            return yield* new InvalidLoan({ reason: "installments would exceed the largest supported amount" })
          }
          // A principal of a few cents over many months rounds the payment up
          // so far that the last month would repay nothing, or pay capital
          // back to the borrower: every month must repay some capital.
          if (schedule.some((line) => !Amount.isPositive(line.capital))) {
            return yield* new InvalidLoan({ reason: "principal too small for that many months" })
          }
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

      // One entry per due installment (monthly from the drawing date), each
      // with its own idempotency key; validated together, recorded in order.
      const processLoans = (now: Date = new Date()) =>
        Effect.gen(function*() {
          const loans = yield* repository.listLoans
          const due: Array<{ readonly entry: JournalEntry; readonly loanId: string; readonly installment: number }> = []
          for (const loan of loans) {
            for (let installment = loan.paidMonths + 1; installment <= loan.months; installment++) {
              const date = installmentDueDate(loan.startDate, installment)
              const line = loan.schedule[installment - 1]
              if (date.getTime() > now.getTime() || line === undefined) break
              due.push({
                loanId: loan.id,
                installment,
                entry: {
                  id: crypto.randomUUID(),
                  date,
                  description: `Loan repayment: ${loan.name} (month ${line.month})`,
                  postings: [
                    { accountId: loan.liabilityAccountId, amount: line.capital },
                    { accountId: loan.interestAccountId, amount: line.interest },
                    { accountId: loan.assetAccountId, amount: Amount.negate(Amount.sum(line.capital, line.interest)) }
                  ],
                  idempotencyKey: installmentKey(loan.id, installment)
                }
              })
            }
          }
          return yield* recordValidated(due, ({ entry, loanId, installment }) =>
            repository.recordInstallment(entry, loanId, installment))
        })

      const setBudget = (input: NewBudget) =>
        Effect.gen(function*() {
          const category = yield* requireCategory(input.categoryId)
          const accounts = yield* repository.listAccounts
          if (accounts.find((a) => a.id === category.accountId)?.type !== "Expense") {
            return yield* new InvalidBudget({ reason: "budgets limit spending: choose an expense category" })
          }
          if (!Amount.isPositive(input.amount)) {
            return yield* new InvalidBudget({ reason: "budget amount must be positive" })
          }
          return yield* repository.upsertBudget({ id: crypto.randomUUID(), ...input })
        })

      const setRule = (input: NewCategoryRule) =>
        Effect.gen(function*() {
          yield* requireCategory(input.categoryId)
          if (matchKey(input.pattern).length < MIN_PATTERN_LENGTH) {
            return yield* new InvalidRule({ reason: `a pattern needs at least ${MIN_PATTERN_LENGTH} characters` })
          }
          return yield* repository.upsertRule({ id: crypto.randomUUID(), ...input })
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

      return Ledger.of({
        workspace: repository.workspace,
        createAccount,
        listAccounts: repository.listAccounts,
        createCategory,
        listCategories: repository.listCategories,
        post,
        reverse,
        importCsv,
        previewImport,
        listEntries: repository.listEntries,
        reconcile: (entryId) => setReconciled(entryId, true),
        unreconcile: (entryId) => setReconciled(entryId, false),
        reconciliation,
        addRecurring,
        listRecurring: repository.listRecurring,
        removeRecurring: (paymentId: string) =>
          Effect.flatMap(repository.deleteRecurring(paymentId), (deleted) =>
            deleted ? Effect.void : Effect.fail(new UnknownRecurring({ recurringId: paymentId }))),
        processRecurring,
        forecast,
        createLoan,
        listLoans: repository.listLoans,
        processLoans,
        setBudget,
        listBudgets: repository.listBudgets,
        removeBudget: (budgetId: string) =>
          Effect.flatMap(repository.deleteBudget(budgetId), (deleted) =>
            deleted ? Effect.void : Effect.fail(new UnknownBudget({ budgetId }))),
        setRule,
        listRules: repository.listRules,
        removeRule: (ruleId: string) =>
          Effect.flatMap(repository.deleteRule(ruleId), (deleted) =>
            deleted ? Effect.void : Effect.fail(new UnknownRule({ ruleId }))),
        budgetStatus,
        spendingByCategory,
        balances,
        summary,
        trialBalance
      })
    })

  // One in-memory ledger (tests).
  static readonly makeMemory = (workspace: Workspace = { id: "memory", name: "In-memory workspace" }) =>
    Effect.flatMap(makeMemoryRepository(workspace), Ledger.make)

  static readonly layerMemory = Layer.effect(Ledger, Ledger.makeMemory()).pipe(Layer.provide(Cobol.layer))
}
