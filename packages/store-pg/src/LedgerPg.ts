import * as L from "@dupl3/ledger"
import { Effect, Layer, Schema } from "effect"
import { SqlClient } from "effect/sql"

type Amount = L.Amount

// Helpers to map PG rows (numeric -> string, timestamptz -> Date).
const toAmount = (v: any): Amount => L.fromString(String(v))
const toDate = (v: any): Date => (v instanceof Date ? v : new Date(String(v).replace(" ", "T")))
const toAccount = (r: any): L.Account =>
  Schema.decodeSync(L.Account)({ id: r.id, name: r.name, type: r.type, currency: r.currency } as any)
const toCategory = (r: any): L.Category =>
  Schema.decodeSync(L.Category)({ id: r.id, name: r.name, accountId: r.account_id } as any)
const toEntry = (r: any, postings: ReadonlyArray<L.Posting>, reconciled: boolean): L.EntryStatus =>
  Schema.decodeSync(L.EntryStatus)({
    id: r.id,
    date: toDate(r.date).toISOString(),
    description: r.description,
    postings: postings.map((p) => ({ accountId: p.accountId, amount: L.format(p.amount) })),
    categoryId: r.category_id ?? undefined,
    reverses: r.reverses ?? undefined,
    idempotencyKey: r.idempotency_key ?? undefined,
    reconciled
  } as any)
const toBudget = (r: any): L.Budget =>
  Schema.decodeSync(L.Budget)({ id: r.id, categoryId: r.category_id, amount: String(r.amount) } as any)
const toRecurring = (r: any): L.RecurringPayment =>
  Schema.decodeSync(L.RecurringPayment)({
    id: r.id,
    description: r.description,
    amount: String(r.amount),
    accountId: r.account_id,
    categoryId: r.category_id,
    dayOfMonth: r.day_of_month,
    nextDate: toDate(r.next_date).toISOString()
  } as any)
const toLoan = (r: any, schedule: ReadonlyArray<L.AmortLine>): L.Loan =>
  Schema.decodeSync(L.Loan)({
    id: r.id,
    name: r.name,
    assetAccountId: r.asset_account_id,
    liabilityAccountId: r.liability_account_id,
    interestAccountId: r.interest_account_id,
    principal: String(r.principal),
    annualRate: String(r.annual_rate),
    months: r.months,
    startDate: toDate(r.start_date).toISOString(),
    schedule: schedule.map((l) => ({
      month: l.month,
      payment: L.format(l.payment),
      interest: L.format(l.interest),
      capital: L.format(l.capital),
      balance: L.format(l.balance)
    })),
    paidMonths: r.paid_months
  } as any)

type LedgerService = ReturnType<typeof L.Ledger.of>

// One PostgreSQL-backed ledger for one user (workspace).
export const makePg = (userId: string): Effect.Effect<LedgerService, any, SqlClient.SqlClient | L.Cobol> =>
  Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const cobol = yield* L.Cobol

    const workspaceRows = yield* sql`select name from workspaces where id = ${userId}`
    const workspace: L.Workspace = {
      id: userId,
      name: (workspaceRows as any[])[0]?.name ?? "Personal workspace"
    }

    const listAccounts = Effect.map(
      sql`select id, name, type, currency from accounts where user_id = ${userId} order by name`,
      (rows) => (rows as any[]).map(toAccount)
    )

    const createAccount = (input: L.NewAccount): Effect.Effect<L.Account, any> =>
      Effect.gen(function*() {
        const id = crypto.randomUUID()
        yield* sql`insert into accounts ${sql.insert({ id, user_id: userId, name: input.name, type: input.type, currency: input.currency })}`
        return Schema.decodeSync(L.Account)({ id, ...input } as any)
      })

    const listCategories = Effect.map(
      sql`select id, name, account_id from categories where user_id = ${userId} order by name`,
      (rows) => (rows as any[]).map(toCategory)
    )

    const createCategory = (input: L.NewCategory): Effect.Effect<L.Category, any> =>
      Effect.gen(function*() {
        const existing = yield* sql`select id from categories where user_id = ${userId} and lower(name) = lower(${input.name})`
        if (existing.length > 0) return yield* new L.DuplicateCategory({ name: input.name })
        const account = yield* createAccount({ name: input.name, type: input.accountType, currency: input.currency })
        const id = crypto.randomUUID()
        yield* sql`insert into categories ${sql.insert({ id, user_id: userId, name: input.name, account_id: account.id })}`
        return Schema.decodeSync(L.Category)({ id, name: input.name, accountId: account.id } as any)
      })

    const findOrCreateCategory = (name: string, accountType: "Expense" | "Income", currency: L.Currency) =>
      Effect.gen(function*() {
        const all = yield* listCategories
        const found = all.find((c) => c.name.toLowerCase() === name.toLowerCase())
        if (found !== undefined) return found
        return yield* createCategory({ name, accountType, currency })
      })

    const allPostingsCsv = Effect.map(
      sql`select p.account_id, p.amount, case when r.entry_id is not null then '1' else '0' end as flag
          from postings p
          join entries e on e.id = p.entry_id
          left join reconciled_entries r on r.entry_id = p.entry_id
          where e.user_id = ${userId}`,
      (rows) => (rows as any[]).map((r) => `${r.account_id},${String(r.amount)},${r.flag}`).join("\n")
    )

    const balances = Effect.flatMap(allPostingsCsv, (csv) => cobol.balancesFromCsv(csv))

    const postEntry = (entry: L.JournalEntry) =>
      Effect.gen(function*() {
        if (entry.postings.length < 2) {
          return yield* new L.InvalidEntry({ entryId: entry.id, reason: "an entry needs at least two postings" })
        }
        const accounts = yield* listAccounts
        const known = new Set(accounts.map((a) => a.id))
        for (const posting of entry.postings) {
          if (!known.has(posting.accountId)) {
            return yield* new L.UnknownAccount({ accountId: posting.accountId })
          }
        }
        if (entry.categoryId !== undefined) {
          const cats = yield* listCategories
          if (!cats.some((c) => c.id === entry.categoryId)) {
            return yield* new L.UnknownCategory({ categoryId: entry.categoryId })
          }
        }
        // Balance, amount validity and overflow are verified by the COBOL
        // engine (validate.cob); the database re-checks them at commit.
        const validation = yield* cobol.validateEntry({
          id: entry.id,
          postings: entry.postings.map((p) => ({ accountId: p.accountId, amount: L.format(p.amount) }))
        })
        if (validation.status === "UNBALANCED") {
          return yield* new L.UnbalancedEntry({
            entryId: entry.id,
            difference: validation.difference ?? L.format(L.sumAll(entry.postings.map((p) => p.amount)))
          })
        }
        if (validation.status !== "OK") {
          return yield* new L.InvalidEntry({ entryId: entry.id, reason: validation.reason ?? validation.status })
        }
        // Atomic write: entry + all postings in one transaction; the deferred
        // constraint trigger re-verifies balance at commit.
        yield* sql.withTransaction(Effect.gen(function*() {
          yield* sql`insert into entries ${sql.insert({
            id: entry.id,
            user_id: userId,
            date: entry.date.toISOString(),
            description: entry.description,
            category_id: entry.categoryId ?? null,
            reverses: entry.reverses ?? null,
            idempotency_key: entry.idempotencyKey ?? null
          })}`
          for (const p of entry.postings) {
            yield* sql`insert into postings ${sql.insert({
              entry_id: entry.id,
              account_id: p.accountId,
              amount: L.format(p.amount)
            })}`
          }
        }))
        return entry
      })

    const entryById = (id: string) =>
      Effect.gen(function*() {
        const rows = yield* sql`select id, date, description, category_id, reverses, idempotency_key from entries where id = ${id} and user_id = ${userId}`
        const r = (rows as any[])[0]
        if (r === undefined) return undefined
        const postings = yield* sql`select account_id, amount from postings where entry_id = ${id}`
        return toEntry(r, (postings as any[]).map((p) => ({ accountId: p.account_id, amount: toAmount(p.amount) })), false)
      })

    const post = (input: L.NewEntry) =>
      Effect.gen(function*() {
        // Duplicate submission of the same operation returns the original.
        if (input.idempotencyKey !== undefined) {
          const rows = yield* sql`select id from entries where user_id = ${userId} and idempotency_key = ${input.idempotencyKey}`
          const existing = (rows as any[])[0]
          if (existing !== undefined) return yield* entryById(existing.id)
        }
        return yield* postEntry({ id: crypto.randomUUID(), ...input })
      })

    const reverse = (entryId: string) =>
      Effect.gen(function*() {
        const original = yield* entryById(entryId)
        if (original === undefined) return yield* new L.UnknownEntry({ entryId })
        const existingRows = yield* sql`select id from entries where user_id = ${userId} and reverses = ${entryId}`
        const existing = (existingRows as any[])[0]
        if (existing !== undefined) return yield* entryById(existing.id)
        return yield* postEntry({
          id: crypto.randomUUID(),
          date: new Date(),
          description: `Reversal: ${original.description}`,
          postings: original.postings.map((p) => ({ accountId: p.accountId, amount: L.negate(p.amount) })),
          categoryId: original.categoryId,
          reverses: entryId
        })
      })

    const importCsv = (input: { accountId: string; csv: string }) =>
      Effect.gen(function*() {
        const parsed = L.parseImportRows(input.csv)
        if (parsed instanceof L.CsvImportError) return yield* parsed
        const accounts = yield* listAccounts
        if (!accounts.some((a) => a.id === input.accountId)) {
          return yield* new L.UnknownAccount({ accountId: input.accountId })
        }
        const imported: L.JournalEntry[] = []
        for (const row of parsed) {
          const line = row.line
          const date = yield* Effect.try({
            try: () => Schema.decodeUnknownSync(Schema.DateFromString)(row.date),
            catch: () => new L.CsvImportError({ line, reason: `invalid date "${row.date}"` })
          })
          const amount = yield* Effect.try({
            try: () => L.fromString(row.amount),
            catch: () => new L.CsvImportError({ line, reason: `invalid amount "${row.amount}"` })
          })
          const category = yield* findOrCreateCategory(
            row.category ?? "Uncategorized",
            L.isNegative(amount) ? "Expense" : "Income",
            "EUR"
          )
          const entry = yield* postEntry({
            id: crypto.randomUUID(),
            date,
            description: row.description,
            postings: [
              { accountId: input.accountId, amount },
              { accountId: category.accountId, amount: L.negate(amount) }
            ],
            categoryId: category.id
          })
          imported.push(entry)
        }
        return { imported: imported.length, entries: imported }
      })

    const listEntries = Effect.gen(function*() {
      const rows = yield* sql`
        select e.id, e.date, e.description, e.category_id, e.reverses, e.idempotency_key,
               coalesce(r.entry_id is not null, false) as reconciled
        from entries e
        left join reconciled_entries r on r.entry_id = e.id
        where e.user_id = ${userId}
        order by e.date, e.id`
      const out: L.EntryStatus[] = []
      for (const r of rows as any[]) {
        const postings = yield* sql`select account_id, amount from postings where entry_id = ${r.id}`
        out.push(
          toEntry(
            r,
            (postings as any[]).map((p) => ({ accountId: p.account_id, amount: toAmount(p.amount) })),
            r.reconciled as boolean
          )
        )
      }
      return out
    })

    const reconcile = (entryId: string) =>
      Effect.gen(function*() {
        const exists = yield* sql`select id from entries where id = ${entryId} and user_id = ${userId}`
        if (exists.length === 0) return yield* new L.UnknownEntry({ entryId })
        yield* sql`insert into reconciled_entries ${sql.insert({ entry_id: entryId, user_id: userId })} on conflict (entry_id) do nothing`
      })

    const unreconcile = (entryId: string) =>
      Effect.gen(function*() {
        const exists = yield* sql`select id from entries where id = ${entryId} and user_id = ${userId}`
        if (exists.length === 0) return yield* new L.UnknownEntry({ entryId })
        yield* sql`delete from reconciled_entries where entry_id = ${entryId}`
      })

    const reconciliation = (accountId: string) =>
      Effect.gen(function*() {
        const csv = yield* allPostingsCsv
        const rec = yield* cobol.balancesFromCsv(csv, "1")
        const pend = yield* cobol.balancesFromCsv(csv, "0")
        const entries = yield* listEntries
        const pendingCount = entries.filter(
          (e) => !e.reconciled && e.postings.some((p) => p.accountId === accountId)
        ).length
        return {
          accountId,
          reconciledBalance: rec.find((b) => b.accountId === accountId)?.balance ?? L.zero,
          pendingBalance: pend.find((b) => b.accountId === accountId)?.balance ?? L.zero,
          pendingCount
        }
      })

    const listRecurring = Effect.map(
      sql`select id, description, amount, account_id, category_id, day_of_month, next_date from recurring_payments where user_id = ${userId} order by next_date`,
      (rows) => (rows as any[]).map(toRecurring)
    )

    const addRecurring = (input: L.NewRecurringPayment) =>
      Effect.gen(function*() {
        const accounts = yield* listAccounts
        if (!accounts.some((a) => a.id === input.accountId)) {
          return yield* new L.UnknownAccount({ accountId: input.accountId })
        }
        const cats = yield* listCategories
        if (!cats.some((c) => c.id === input.categoryId)) {
          return yield* new L.UnknownCategory({ categoryId: input.categoryId })
        }
        if (L.isZero(input.amount)) {
          return yield* new L.InvalidRecurring({ reason: "amount must be non-zero" })
        }
        const id = crypto.randomUUID()
        const nextDate = L.nextOccurrence(input.dayOfMonth, new Date())
        yield* sql`insert into recurring_payments ${sql.insert({
          id,
          user_id: userId,
          description: input.description,
          amount: L.format(input.amount),
          account_id: input.accountId,
          category_id: input.categoryId,
          day_of_month: input.dayOfMonth,
          next_date: nextDate.toISOString()
        })}`
        return Schema.decodeSync(L.RecurringPayment)({
          id,
          description: input.description,
          amount: L.format(input.amount),
          accountId: input.accountId,
          categoryId: input.categoryId,
          dayOfMonth: input.dayOfMonth,
          nextDate: nextDate.toISOString()
        } as any)
      })

    const processRecurring = (now: Date = new Date()) =>
      Effect.gen(function*() {
        const recs = yield* listRecurring
        const cats = yield* listCategories
        const created: L.JournalEntry[] = []
        for (const r of recs) {
          const category = cats.find((c) => c.id === r.categoryId)
          if (category === undefined) continue
          let next = r.nextDate
          let paid = 0
          while (next.getTime() <= now.getTime()) {
            const entry = yield* postEntry({
              id: crypto.randomUUID(),
              date: next,
              description: r.description,
              postings: [
                { accountId: r.accountId, amount: r.amount },
                { accountId: category.accountId, amount: L.negate(r.amount) }
              ],
              categoryId: r.categoryId
            })
            created.push(entry)
            next = L.advanceMonth(next, r.dayOfMonth)
            paid++
          }
          if (paid > 0) {
            yield* sql`update recurring_payments set next_date = ${next.toISOString()} where id = ${r.id}`
          }
        }
        return { processed: created.length, entries: created }
      })

    const forecast = (until: Date) =>
      Effect.gen(function*() {
        const recs = yield* listRecurring
        const accts = yield* listAccounts
        const csv = recs
          .map((r) => `R,${r.accountId},${L.format(r.amount)},${r.dayOfMonth},${r.nextDate.toISOString().slice(0, 10)}`)
          .join("\n")
        const rows = yield* cobol.forecastFromCsv(csv, until.toISOString().slice(0, 10))
        const currentByAccount = new Map((yield* balances).map((b) => [b.accountId, b.balance]))
        const monthsByAccount = new Map<string, Map<string, Amount>>()
        for (const row of rows) {
          let months = monthsByAccount.get(row.accountId)
          if (months === undefined) {
            months = new Map()
            monthsByAccount.set(row.accountId, months)
          }
          months.set(row.month, L.sum(months.get(row.month) ?? L.zero, row.total))
        }
        const accountIds = [...new Set([...monthsByAccount.keys(), ...accts.map((a) => a.id)])].sort()
        return accountIds.map((accountId) => {
          const current = currentByAccount.get(accountId) ?? L.zero
          const months = [...(monthsByAccount.get(accountId)?.entries() ?? [])].sort((a, b) => a[0].localeCompare(b[0]))
          let balance = current
          const projections = months.map(([month, delta]) => {
            balance = L.sum(balance, delta)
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

    const listLoans = Effect.gen(function*() {
      const rows = yield* sql`select * from loans where user_id = ${userId} order by start_date`
      const out: L.Loan[] = []
      for (const r of rows as any[]) {
        const sched = yield* sql`select month, payment, interest, capital, balance from loan_schedule where loan_id = ${r.id} order by month`
        out.push(
          toLoan(
            r,
            (sched as any[]).map((s) => ({
              month: s.month,
              payment: toAmount(s.payment),
              interest: toAmount(s.interest),
              capital: toAmount(s.capital),
              balance: toAmount(s.balance)
            }))
          )
        )
      }
      return out
    })

    const createLoan = (input: L.NewLoan) =>
      Effect.gen(function*() {
        const accounts = yield* listAccounts
        const asset = accounts.find((a) => a.id === input.accountId)
        if (asset === undefined) return yield* new L.UnknownAccount({ accountId: input.accountId })
        if (L.isZero(input.principal) || L.format(input.principal).startsWith("-")) {
          return yield* new L.InvalidLoan({ reason: "principal must be positive" })
        }
        const liabilityAccount = yield* createAccount({ name: `Loan: ${input.name}`, type: "Liability", currency: asset.currency })
        const interestCategory = yield* findOrCreateCategory("Loan interest", "Expense", asset.currency)
        const schedule = yield* cobol.amortize(L.format(input.principal), L.format(input.annualRate), input.months)
        const id = crypto.randomUUID()
        const startDate = new Date()
        yield* sql.withTransaction(Effect.gen(function*() {
          yield* sql`insert into loans ${sql.insert({
            id,
            user_id: userId,
            name: input.name,
            asset_account_id: input.accountId,
            liability_account_id: liabilityAccount.id,
            interest_account_id: interestCategory.accountId,
            principal: L.format(input.principal),
            annual_rate: L.format(input.annualRate),
            months: input.months,
            start_date: startDate.toISOString(),
            paid_months: 0
          })}`
          for (const l of schedule) {
            yield* sql`insert into loan_schedule ${sql.insert({
              loan_id: id,
              month: l.month,
              payment: L.format(l.payment),
              interest: L.format(l.interest),
              capital: L.format(l.capital),
              balance: L.format(l.balance)
            })}`
          }
          yield* postEntry({
            id: crypto.randomUUID(),
            date: startDate,
            description: `Loan drawn: ${input.name}`,
            postings: [
              { accountId: input.accountId, amount: input.principal },
              { accountId: liabilityAccount.id, amount: L.negate(input.principal) }
            ]
          })
        }))
        const loans = yield* listLoans
        return loans.find((l) => l.id === id)!
      })

    const processLoans = (now: Date = new Date()) =>
      Effect.gen(function*() {
        const loans = yield* listLoans
        const created: L.JournalEntry[] = []
        for (const loan of loans) {
          let paidMonths = loan.paidMonths
          while (paidMonths < loan.months) {
            const due = L.advanceMonth(loan.startDate, paidMonths + 1)
            if (due.getTime() > now.getTime()) break
            const line = loan.schedule[paidMonths]!
            const entry = yield* postEntry({
              id: crypto.randomUUID(),
              date: due,
              description: `Loan repayment: ${loan.name} (month ${line.month})`,
              postings: [
                { accountId: loan.liabilityAccountId, amount: line.capital },
                { accountId: loan.interestAccountId, amount: line.interest },
                { accountId: loan.assetAccountId, amount: L.negate(L.sum(line.capital, line.interest)) }
              ]
            })
            created.push(entry)
            paidMonths++
            yield* sql`update loans set paid_months = ${paidMonths} where id = ${loan.id}`
          }
        }
        return { processed: created.length, entries: created }
      })

    const listBudgets = Effect.map(
      sql`select id, category_id, amount from budgets where user_id = ${userId} order by id`,
      (rows) => (rows as any[]).map(toBudget)
    )

    const setBudget = (input: L.NewBudget) =>
      Effect.gen(function*() {
        const cats = yield* listCategories
        if (!cats.some((c) => c.id === input.categoryId)) {
          return yield* new L.UnknownCategory({ categoryId: input.categoryId })
        }
        if (L.format(input.amount).startsWith("-") || L.isZero(input.amount)) {
          return yield* new L.InvalidBudget({ reason: "budget amount must be positive" })
        }
        const existing = yield* sql`select id from budgets where user_id = ${userId} and category_id = ${input.categoryId}`
        const id = existing.length > 0 ? String((existing as any[])[0].id) : crypto.randomUUID()
        yield* sql`insert into budgets ${sql.insert({ id, user_id: userId, category_id: input.categoryId, amount: L.format(input.amount) })} on conflict (user_id, category_id) do update set amount = ${L.format(input.amount)}`
        return Schema.decodeSync(L.Budget)({ id, categoryId: input.categoryId, amount: L.format(input.amount) } as any)
      })

    const postingsCsvWithDates = Effect.map(
      sql`select p.account_id, p.amount, to_char(e.date at time zone 'UTC', 'YYYY-MM-DD') as date
          from postings p join entries e on e.id = p.entry_id where e.user_id = ${userId}`,
      (rows) => (rows as any[]).map((r) => `P,${r.account_id},${String(r.amount)},${r.date}`).join("\n")
    )

    const budgetStatus = (month: string) =>
      Effect.gen(function*() {
        const csv = yield* postingsCsvWithDates
        const spentByAccount = new Map(
          (yield* cobol.spendingFromCsv(csv, month)).map((s) => [s.accountId, s.balance])
        )
        const cats = yield* listCategories
        const allBudgets = yield* listBudgets
        return allBudgets.map((budget) => {
          const category = cats.find((c) => c.id === budget.categoryId)
          const spent = spentByAccount.get(category?.accountId ?? "") ?? L.zero
          return {
            budgetId: budget.id,
            categoryId: budget.categoryId,
            name: category?.name ?? "",
            amount: budget.amount,
            spent,
            remaining: L.sum(budget.amount, L.negate(spent))
          }
        })
      })

    const spendingByCategory = (month: string) =>
      Effect.gen(function*() {
        const csv = yield* postingsCsvWithDates
        const spentByAccount = new Map(
          (yield* cobol.spendingFromCsv(csv, month)).map((s) => [s.accountId, s.balance])
        )
        const cats = yield* listCategories
        return cats
          .map((c) => ({ categoryId: c.id, name: c.name, total: spentByAccount.get(c.accountId) ?? L.zero }))
          .filter((c) => !L.isZero(c.total))
          .sort((a, b) => L.format(b.total).localeCompare(L.format(a.total)))
      })

    const summary = Effect.gen(function*() {
      const accts = yield* listAccounts
      const postings = yield* sql`
        select p.account_id, p.amount from postings p join entries e on e.id = p.entry_id where e.user_id = ${userId}`
      const ledgerFile = [
        ...accts.map((a) => `A,${a.id},${a.type}`),
        ...(postings as any[]).map((p) => `P,${p.account_id},${String(p.amount)}`)
      ].join("\n")
      const totals = yield* cobol.summary(ledgerFile)
      const byAccount = new Map((yield* balances).map((b) => [b.accountId, b.balance]))
      const cats = yield* listCategories
      const byCategory = cats.map((c) => ({
        categoryId: c.id,
        name: c.name,
        total: byAccount.get(c.accountId) ?? L.zero
      }))
      return { ...totals, byCategory }
    })

    return L.Ledger.of({
      // every method below is wrapped to convert SqlError into StoreError
      workspace,
      createAccount: createAccount,
      listAccounts: listAccounts,
      createCategory: createCategory,
      listCategories: listCategories,
      post: post,
      reverse: reverse,
      importCsv: importCsv,
      listEntries: listEntries,
      reconcile: reconcile,
      unreconcile: unreconcile,
      reconciliation: reconciliation,
      addRecurring: addRecurring,
      listRecurring: listRecurring,
      processRecurring: processRecurring,
      forecast: forecast,
      createLoan: createLoan,
      listLoans: listLoans,
      processLoans: processLoans,
      setBudget: setBudget,
      listBudgets: listBudgets,
      budgetStatus: budgetStatus,
      spendingByCategory: spendingByCategory,
      balances: balances,
      summary
    } as any)
  })

export const ledgerLayerPg = (userId: string) =>
  Layer.effect(L.Ledger, makePg(userId)).pipe(Layer.provide(L.Cobol.layer))
