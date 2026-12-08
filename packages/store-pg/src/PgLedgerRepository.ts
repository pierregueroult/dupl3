import * as L from "@dupl3/ledger"
import { Array as Arr, Effect, Layer, Schema } from "effect"
import { SqlClient, SqlError } from "effect/sql"

// Row shapes as returned by PostgreSQL: `numeric` arrives as a string and
// `timestamptz` as a Date, both converted at this boundary.
interface AccountRow {
  readonly id: string
  readonly name: string
  readonly type: string
  readonly currency: string
}
interface CategoryRow {
  readonly id: string
  readonly name: string
  readonly account_id: string
}
interface EntryRow {
  readonly id: string
  readonly date: unknown
  readonly description: string
  readonly category_id: string | null
  readonly reverses: string | null
  readonly idempotency_key: string | null
  readonly reconciled: boolean
  readonly account_id: string
  readonly amount: unknown
}
interface PostingRow {
  readonly account_id: string
  readonly amount: unknown
  readonly date: unknown
  readonly reconciled: boolean
}
interface BudgetRow {
  readonly id: string
  readonly category_id: string
  readonly amount: unknown
}
interface RuleRow {
  readonly id: string
  readonly pattern: string
  readonly category_id: string
}

interface RecurringRow {
  readonly id: string
  readonly description: string
  readonly amount: unknown
  readonly account_id: string
  readonly category_id: string
  readonly day_of_month: number
  readonly next_date: unknown
}
interface LoanRow {
  readonly id: string
  readonly name: string
  readonly asset_account_id: string
  readonly liability_account_id: string
  readonly interest_account_id: string
  readonly principal: unknown
  readonly annual_rate: unknown
  readonly months: number
  readonly start_date: unknown
  readonly paid_months: number
}
interface ScheduleRow {
  readonly loan_id: string
  readonly month: number
  readonly payment: unknown
  readonly interest: unknown
  readonly capital: unknown
  readonly balance: unknown
}
interface IdRow {
  readonly id: string
}

const toDate = (v: unknown): Date => (v instanceof Date ? v : new Date(String(v).replace(" ", "T")))
// numeric(38,10) comes back as "42.1000000000": normalized to "42.1".
const amountText = (v: unknown): string => L.format(L.fromString(String(v)))

const toAccount = (r: AccountRow): L.Account =>
  Schema.decodeUnknownSync(L.Account)({ id: r.id, name: r.name, type: r.type, currency: r.currency })
const toCategory = (r: CategoryRow): L.Category => ({ id: r.id, name: r.name, accountId: r.account_id })
const toBudget = (r: BudgetRow): L.Budget =>
  Schema.decodeUnknownSync(L.Budget)({ id: r.id, categoryId: r.category_id, amount: amountText(r.amount) })
const toRule = (r: RuleRow): L.CategoryRule => ({ id: r.id, pattern: r.pattern, categoryId: r.category_id })
const toRecurring = (r: RecurringRow): L.RecurringPayment =>
  Schema.decodeUnknownSync(L.RecurringPayment)({
    id: r.id,
    description: r.description,
    amount: amountText(r.amount),
    accountId: r.account_id,
    categoryId: r.category_id,
    dayOfMonth: r.day_of_month,
    nextDate: toDate(r.next_date).toISOString()
  })
const toLoan = (r: LoanRow, schedule: ReadonlyArray<ScheduleRow>): L.Loan =>
  Schema.decodeUnknownSync(L.Loan)({
    id: r.id,
    name: r.name,
    assetAccountId: r.asset_account_id,
    liabilityAccountId: r.liability_account_id,
    interestAccountId: r.interest_account_id,
    principal: amountText(r.principal),
    annualRate: amountText(r.annual_rate),
    months: r.months,
    startDate: toDate(r.start_date).toISOString(),
    schedule: schedule.map((l) => ({
      month: l.month,
      payment: amountText(l.payment),
      interest: amountText(l.interest),
      capital: amountText(l.capital),
      balance: amountText(l.balance)
    })),
    paidMonths: r.paid_months
  })

// Entries come back as one row per posting, ordered by entry.
const groupEntries = (rows: ReadonlyArray<EntryRow>): ReadonlyArray<L.EntryStatus> => {
  const grouped = new Map<string, Array<EntryRow>>()
  for (const row of rows) grouped.set(row.id, [...(grouped.get(row.id) ?? []), row])
  return [...grouped.values()].flatMap((postings) => {
    const r = postings[0]
    if (r === undefined) return []
    return [Schema.decodeUnknownSync(L.EntryStatus)({
      id: r.id,
      date: toDate(r.date).toISOString(),
      description: r.description,
      postings: postings.map((p) => ({ accountId: p.account_id, amount: amountText(p.amount) })),
      ...(r.category_id !== null ? { categoryId: r.category_id } : {}),
      ...(r.reverses !== null ? { reverses: r.reverses } : {}),
      ...(r.idempotency_key !== null ? { idempotencyKey: r.idempotency_key } : {}),
      reconciled: r.reconciled
    })]
  })
}

// A storage failure is a defect carrying a StoreError (the HTTP layer
// answers 500); the repository interface has no typed error.
const orDefect = <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, never, R> =>
  Effect.catch(effect, (error) =>
    Effect.die(new L.StoreError({ reason: SqlError.isSqlError(error) ? error.message : String(error) })))

// PostgreSQL storage of one user's workspace. Atomicity comes from
// transactions, idempotency from the unique indexes on (user_id,
// idempotency_key) and (user_id, reverses).
export const makePgLedgerRepository = (
  userId: string
): Effect.Effect<L.LedgerRepository, never, SqlClient.SqlClient> =>
  Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient

    const nameRows = yield* orDefect(sql<{ readonly name: string }>`select name from workspaces where id = ${userId}`)
    const workspace: L.Workspace = { id: userId, name: nameRows[0]?.name ?? "Personal workspace" }

    const insertAccount = (account: L.Account) =>
      sql`insert into accounts ${sql.insert({ id: account.id, user_id: userId, name: account.name, type: account.type, currency: account.currency })}`

    // Entries with their postings, one row per posting, optionally filtered on
    // one column of a closed set (never a name taken from user input).
    const queryEntries = (filter?: { readonly column: "id" | "idempotency_key" | "reverses"; readonly value: string }) =>
      sql<EntryRow>`
        select e.id, e.date, e.description, e.category_id, e.reverses, e.idempotency_key,
               (r.entry_id is not null) as reconciled, p.account_id, p.amount
        from entries e
        join postings p on p.entry_id = e.id
        left join reconciled_entries r on r.entry_id = e.id
        where e.user_id = ${userId} ${filter === undefined ? sql.literal("") : sql`and ${sql.literal(`e.${filter.column}`)} = ${filter.value}`}
        order by e.date, e.id, p.account_id`

    const findEntryBy = (column: "id" | "idempotency_key" | "reverses", value: string) =>
      Effect.map(queryEntries({ column, value }), (rows) => groupEntries(rows)[0])

    // Inserts one entry unless its idempotency key or reversal target is
    // taken; returns the entry actually stored.
    const insertEntry = (entry: L.JournalEntry) =>
      Effect.gen(function*() {
        const inserted = yield* sql<IdRow>`insert into entries ${sql.insert({
          id: entry.id,
          user_id: userId,
          date: entry.date.toISOString(),
          description: entry.description,
          category_id: entry.categoryId ?? null,
          reverses: entry.reverses ?? null,
          idempotency_key: entry.idempotencyKey ?? null
        })} on conflict do nothing returning id`
        if (inserted.length > 0) {
          const postings: ReadonlyArray<Record<string, unknown>> = entry.postings.map((p) => ({ entry_id: entry.id, account_id: p.accountId, amount: L.format(p.amount) }))
          if (Arr.isReadonlyArrayNonEmpty(postings)) yield* sql`insert into postings ${sql.insert(postings)}`
          return entry
        }
        const existing = entry.idempotencyKey !== undefined
          ? yield* findEntryBy("idempotency_key", entry.idempotencyKey)
          : entry.reverses !== undefined
          ? yield* findEntryBy("reverses", entry.reverses)
          : undefined
        if (existing === undefined) {
          return yield* Effect.die(new L.StoreError({ reason: `entry ${entry.id} conflicts with no visible entry` }))
        }
        const { reconciled: _reconciled, ...stored } = existing
        return stored
      })

    const listLoans = Effect.gen(function*() {
      const rows = yield* sql<LoanRow>`select id, name, asset_account_id, liability_account_id, interest_account_id, principal, annual_rate, months, start_date, paid_months from loans where user_id = ${userId} order by start_date, id`
      if (rows.length === 0) return []
      const schedule = yield* sql<ScheduleRow>`select loan_id, month, payment, interest, capital, balance from loan_schedule where ${sql.in("loan_id", rows.map((r) => r.id))} order by loan_id, month`
      return rows.map((r) => toLoan(r, schedule.filter((s) => s.loan_id === r.id)))
    })

    const repository: L.LedgerRepository = {
      workspace,

      listAccounts: orDefect(Effect.map(
        sql<AccountRow>`select id, name, type, currency from accounts where user_id = ${userId} order by name, id`,
        (rows) => rows.map(toAccount)
      )),
      insertAccount: (account) => orDefect(insertAccount(account)),

      listCategories: orDefect(Effect.map(
        sql<CategoryRow>`select id, name, account_id from categories where user_id = ${userId} order by name, id`,
        (rows) => rows.map(toCategory)
      )),
      insertCategory: (category, account) =>
        orDefect(Effect.gen(function*() {
          const findByName = sql<CategoryRow>`select id, name, account_id from categories where user_id = ${userId} and lower(name) = lower(${category.name})`
          const existing = (yield* findByName)[0]
          if (existing !== undefined) return { category: toCategory(existing), created: false }
          const created = yield* sql.withTransaction(Effect.gen(function*() {
            yield* insertAccount(account)
            yield* sql`insert into categories ${sql.insert({ id: category.id, user_id: userId, name: category.name, account_id: account.id })}`
          })).pipe(
            Effect.as(true),
            // Created concurrently: the unique index on (user_id, lower(name)) won.
            Effect.catchIf(
              (error) => SqlError.isSqlError(error) && error.reason._tag === "UniqueViolation",
              () => Effect.succeed(false)
            )
          )
          if (created) return { category: { ...category, accountId: account.id }, created: true }
          const winner = (yield* findByName)[0]
          if (winner === undefined) return yield* Effect.die(new L.StoreError({ reason: "category vanished" }))
          return { category: toCategory(winner), created: false }
        })),

      listEntries: orDefect(Effect.map(queryEntries(), groupEntries)),
      findEntry: (entryId) => orDefect(findEntryBy("id", entryId)),
      findByIdempotencyKey: (key) => orDefect(findEntryBy("idempotency_key", key)),
      // Served by the unique (user_id, idempotency_key) index; a statement has
      // at most 20000 rows, well under PostgreSQL's 65535 parameters.
      findTakenKeys: (keys) =>
        keys.length === 0
          ? Effect.succeed(new Set<string>())
          : orDefect(Effect.map(
            sql<{ readonly idempotency_key: string }>`select idempotency_key from entries where user_id = ${userId} and idempotency_key in ${sql.in(keys)}`,
            (rows) => new Set(rows.map((r) => r.idempotency_key))
          )),
      findReversalOf: (entryId) => orDefect(findEntryBy("reverses", entryId)),
      insertEntries: (entries) =>
        orDefect(sql.withTransaction(Effect.forEach(entries, insertEntry))),
      setReconciled: (entryId, reconciled) =>
        orDefect(Effect.gen(function*() {
          const exists = yield* sql<IdRow>`select id from entries where id = ${entryId} and user_id = ${userId}`
          if (exists.length === 0) return false
          if (reconciled) {
            yield* sql`insert into reconciled_entries ${sql.insert({ entry_id: entryId, user_id: userId })} on conflict (entry_id) do nothing`
          } else {
            yield* sql`delete from reconciled_entries where entry_id = ${entryId} and user_id = ${userId}`
          }
          return true
        })),
      listPostings: orDefect(Effect.map(
        sql<PostingRow>`
          select p.account_id, p.amount, e.date, (r.entry_id is not null) as reconciled
          from postings p
          join entries e on e.id = p.entry_id
          left join reconciled_entries r on r.entry_id = p.entry_id
          where e.user_id = ${userId}`,
        (rows) => rows.map((r) => ({
          accountId: r.account_id,
          amount: L.fromString(amountText(r.amount)),
          date: toDate(r.date),
          reconciled: r.reconciled
        }))
      )),

      listBudgets: orDefect(Effect.map(
        sql<BudgetRow>`select id, category_id, amount from budgets where user_id = ${userId} order by id`,
        (rows) => rows.map(toBudget)
      )),
      upsertBudget: (budget) =>
        orDefect(Effect.map(
          sql<IdRow>`insert into budgets ${sql.insert({ id: budget.id, user_id: userId, category_id: budget.categoryId, amount: L.format(budget.amount) })}
            on conflict (user_id, category_id) do update set amount = excluded.amount returning id`,
          (rows) => ({ ...budget, id: rows[0]?.id ?? budget.id })
        )),

      listRules: orDefect(Effect.map(
        sql<RuleRow>`select id, pattern, category_id from category_rules where user_id = ${userId} order by match_key`,
        (rows) => rows.map(toRule)
      )),
      upsertRule: (rule) =>
        orDefect(Effect.map(
          sql<RuleRow>`insert into category_rules ${sql.insert({ id: rule.id, user_id: userId, pattern: rule.pattern, match_key: L.matchKey(rule.pattern), category_id: rule.categoryId })}
            on conflict (user_id, match_key) do update set pattern = excluded.pattern, category_id = excluded.category_id
            returning id, pattern, category_id`,
          (rows) => (rows[0] === undefined ? rule : toRule(rows[0]))
        )),
      deleteRule: (ruleId) =>
        orDefect(Effect.map(
          sql<IdRow>`delete from category_rules where id = ${ruleId} and user_id = ${userId} returning id`,
          (rows) => rows.length > 0
        )),

      deleteBudget: (budgetId) =>
        orDefect(Effect.map(
          sql<IdRow>`delete from budgets where id = ${budgetId} and user_id = ${userId} returning id`,
          (rows) => rows.length > 0
        )),

      listRecurring: orDefect(Effect.map(
        sql<RecurringRow>`select id, description, amount, account_id, category_id, day_of_month, next_date from recurring_payments where user_id = ${userId} order by next_date, id`,
        (rows) => rows.map(toRecurring)
      )),
      insertRecurring: (payment) =>
        orDefect(sql`insert into recurring_payments ${sql.insert({
          id: payment.id,
          user_id: userId,
          description: payment.description,
          amount: L.format(payment.amount),
          account_id: payment.accountId,
          category_id: payment.categoryId,
          day_of_month: payment.dayOfMonth,
          next_date: payment.nextDate.toISOString()
        })}`),
      deleteRecurring: (paymentId) =>
        orDefect(Effect.map(
          sql<IdRow>`delete from recurring_payments where id = ${paymentId} and user_id = ${userId} returning id`,
          (rows) => rows.length > 0
        )),
      recordOccurrence: (entry, paymentId, nextDate) =>
        orDefect(sql.withTransaction(Effect.gen(function*() {
          const stored = yield* insertEntry(entry)
          yield* sql`update recurring_payments set next_date = ${nextDate.toISOString()}
            where id = ${paymentId} and user_id = ${userId} and next_date < ${nextDate.toISOString()}`
          return stored
        }))),

      listLoans: orDefect(listLoans),
      insertLoan: (loan, liabilityAccount, drawing) =>
        orDefect(sql.withTransaction(Effect.gen(function*() {
          yield* insertAccount(liabilityAccount)
          yield* sql`insert into loans ${sql.insert({
            id: loan.id,
            user_id: userId,
            name: loan.name,
            asset_account_id: loan.assetAccountId,
            liability_account_id: loan.liabilityAccountId,
            interest_account_id: loan.interestAccountId,
            principal: L.format(loan.principal),
            annual_rate: L.format(loan.annualRate),
            months: loan.months,
            start_date: loan.startDate.toISOString(),
            paid_months: loan.paidMonths
          })}`
          const lines: ReadonlyArray<Record<string, unknown>> = loan.schedule.map((l) => ({
            loan_id: loan.id,
            month: l.month,
            payment: L.format(l.payment),
            interest: L.format(l.interest),
            capital: L.format(l.capital),
            balance: L.format(l.balance)
          }))
          if (Arr.isReadonlyArrayNonEmpty(lines)) yield* sql`insert into loan_schedule ${sql.insert(lines)}`
          yield* insertEntry(drawing)
        }))),
      recordInstallment: (entry, loanId, installment) =>
        orDefect(sql.withTransaction(Effect.gen(function*() {
          const stored = yield* insertEntry(entry)
          yield* sql`update loans set paid_months = greatest(paid_months, ${installment}) where id = ${loanId} and user_id = ${userId}`
          return stored
        })))
    }
    return repository
  })

// One registry of PostgreSQL-backed ledgers, one per user.
export const ledgerRegistryLayerPg = Layer.effect(
  L.LedgerRegistry,
  Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    return yield* L.LedgerRegistry.make((userId) =>
      makePgLedgerRepository(userId).pipe(Effect.provideService(SqlClient.SqlClient, sql)))
  })
).pipe(Layer.provide(L.Cobol.layer))
