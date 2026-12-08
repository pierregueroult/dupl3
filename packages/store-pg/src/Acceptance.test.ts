import { expect, test } from "bun:test"
import * as L from "@dupl3/ledger"
import { Effect } from "effect"
import { SqlClient } from "effect/sql"
import { pgLedger as makeLedger, runPgTest as withPg } from "./testing.ts"

// A failed SQL statement: its PostgreSQL cause, flattened for assertions.
const errText = (e: unknown): string => {
  const cause = typeof e === "object" && e !== null && "cause" in e ? e.cause : undefined
  const message = cause instanceof Error ? cause.message : ""
  return `${String(e)} ${message} ${JSON.stringify(cause ?? {})}`
}

const userA = "acc-user-a"
const userB = "acc-user-b"

// Milestone 01 acceptance scenario, persisted in PostgreSQL.
test("acceptance scenario on PostgreSQL", async () => {
  await withPg(Effect.gen(function*() {
    const ledger = yield* makeLedger(userA)
    expect(ledger.workspace.id).toBe(userA)

    const checking = yield* ledger.createAccount({ name: "Checking", type: "Asset", currency: "EUR" })
    const savings = yield* ledger.createAccount({ name: "Savings", type: "Asset", currency: "EUR" })
    const equity = yield* ledger.createAccount({ name: "Opening balances", type: "Equity", currency: "EUR" })
    const salary = yield* ledger.createCategory({ name: "Salary", accountType: "Income", currency: "EUR" })
    const rent = yield* ledger.createCategory({ name: "Rent", accountType: "Expense", currency: "EUR" })
    const groceries = yield* ledger.createCategory({ name: "Groceries", accountType: "Expense", currency: "EUR" })
    const post = (
      description: string,
      postings: ReadonlyArray<{ accountId: string; amount: string }>,
      categoryId?: string,
      idempotencyKey?: string
    ) =>
      ledger.post({
        date: new Date("2026-12-06"),
        description,
        postings: postings.map((p) => ({ accountId: p.accountId, amount: L.fromString(p.amount) })),
        ...(categoryId !== undefined ? { categoryId } : {}),
        ...(idempotencyKey !== undefined ? { idempotencyKey } : {})
      })

    yield* post("Opening checking", [{ accountId: checking.id, amount: "2000" }, { accountId: equity.id, amount: "-2000" }])
    yield* post("Opening savings", [{ accountId: savings.id, amount: "500" }, { accountId: equity.id, amount: "-500" }])
    yield* post("Salary", [{ accountId: checking.id, amount: "2500" }, { accountId: salary.accountId, amount: "-2500" }], salary.id, "op-salary")
    yield* post("Rent", [{ accountId: rent.accountId, amount: "850" }, { accountId: checking.id, amount: "-850" }], rent.id)
    const groc = yield* post("Groceries", [{ accountId: groceries.accountId, amount: "42.50" }, { accountId: checking.id, amount: "-42.50" }], groceries.id)
    yield* post("Transfer", [{ accountId: savings.id, amount: "300" }, { accountId: checking.id, amount: "-300" }])

    const balanceOf = (id: string) =>
      Effect.map(ledger.balances, (bs) => L.format(bs.find((b) => b.accountId === id)?.balance ?? L.zero))
    expect(yield* balanceOf(checking.id)).toBe("3307.5")
    expect(yield* balanceOf(savings.id)).toBe("800")
    const summary = yield* ledger.summary
    expect(L.format(summary.income)).toBe("2500")
    expect(L.format(summary.expenses)).toBe("892.5")
    expect(L.format(summary.netWorth)).toBe("4107.5")

    // Duplicate submission with the same idempotency key: no duplicate entry.
    const again = yield* post("Salary", [{ accountId: checking.id, amount: "2500" }, { accountId: salary.accountId, amount: "-2500" }], salary.id, "op-salary")
    const entries = yield* ledger.listEntries
    expect(entries.filter((e) => e.idempotencyKey === "op-salary").length).toBe(1)
    expect(again.id).toBe(entries.find((e) => e.idempotencyKey === "op-salary")!.id)

    // Reversal: original intact, checking 3350, expenses 850.
    const reversal = yield* ledger.reverse(groc.id)
    expect(reversal.reverses).toBe(groc.id)
    expect(yield* balanceOf(checking.id)).toBe("3350")
    const summary2 = yield* ledger.summary
    expect(L.format(summary2.expenses)).toBe("850")
    const all = yield* ledger.listEntries
    expect(all.some((e) => e.id === groc.id && e.reverses === undefined)).toBe(true)
    expect(all.some((e) => e.reverses === groc.id)).toBe(true)

    // Reversing twice is idempotent.
    const reversal2 = yield* ledger.reverse(groc.id)
    expect(reversal2.id).toBe(reversal.id)

    // Every persisted entry is balanced (verified again by COBOL).
    const cobol = yield* L.Cobol
    for (const e of all) {
      const v = yield* cobol.validateEntry({
        id: e.id,
        postings: e.postings.map((p) => ({ accountId: p.accountId, amount: L.format(p.amount) }))
      })
      expect(v.status).toBe("OK")
    }
  }))
})

test("PG: atomicity - a failed post leaves no partial rows", async () => {
  await withPg(Effect.gen(function*() {
    const ledger = yield* makeLedger(userA)
    const checking = yield* ledger.createAccount({ name: "Checking", type: "Asset", currency: "EUR" })
    const before = (yield* ledger.listEntries).length
    const err = yield* Effect.flip(ledger.post({
      date: new Date("2026-12-06"),
      description: "broken",
      postings: [
        { accountId: checking.id, amount: L.fromString("10") },
        { accountId: "no-such-account", amount: L.fromString("-10") }
      ]
    }))
    expect(err._tag).toBe("UnknownAccount")
    expect((yield* ledger.listEntries).length).toBe(before)
    const sql = yield* SqlClient.SqlClient
    const rows = yield* sql<{ readonly n: number }>`select count(*)::int as n from postings p join entries e on e.id = p.entry_id where e.user_id = ${userA}`
    expect(rows[0]?.n).toBe(0)
  }))
})

test("PG: workspace isolation - no cross-workspace references, at app and DB level", async () => {
  await withPg(Effect.gen(function*() {
    const ledgerA = yield* makeLedger(userA)
    const ledgerB = yield* makeLedger(userB)
    const checkingA = yield* ledgerA.createAccount({ name: "A checking", type: "Asset", currency: "EUR" })
    const checkingB = yield* ledgerB.createAccount({ name: "B checking", type: "Asset", currency: "EUR" })
    const expenseB = yield* ledgerB.createAccount({ name: "B expense", type: "Expense", currency: "EUR" })
    // App level: user B cannot post to user A's account.
    const err = yield* Effect.flip(ledgerB.post({
      date: new Date("2026-12-06"),
      description: "cross-workspace",
      postings: [
        { accountId: checkingA.id, amount: L.fromString("10") },
        { accountId: checkingB.id, amount: L.fromString("-10") }
      ]
    }))
    expect(err._tag).toBe("UnknownAccount")
    // DB level: a direct cross-workspace posting insert is rejected by trigger.
    const sql = yield* SqlClient.SqlClient
    const triggerErr = yield* Effect.flip(sql.withTransaction(Effect.gen(function*() {
      yield* sql`insert into entries ${sql.insert({ id: "acc-cross-entry", user_id: userB, date: "2026-12-06", description: "x", category_id: null, reverses: null, idempotency_key: null })}`
      yield* sql`insert into postings ${sql.insert({ entry_id: "acc-cross-entry", account_id: checkingA.id, amount: "10" })}`
      yield* sql`insert into postings ${sql.insert({ entry_id: "acc-cross-entry", account_id: checkingB.id, amount: "-10" })}`
    })))
    expect(errText(triggerErr)).toMatch(/P0001.*dupl3_workspace_refs/s)
    // And an unbalanced entry is rejected at commit by the deferred trigger.
    const balErr = yield* Effect.flip(sql.withTransaction(Effect.gen(function*() {
      yield* sql`insert into entries ${sql.insert({ id: "acc-unbalanced", user_id: userB, date: "2026-12-06", description: "y", category_id: null, reverses: null, idempotency_key: null })}`
      yield* sql`insert into postings ${sql.insert({ entry_id: "acc-unbalanced", account_id: checkingB.id, amount: "10" })}`
      yield* sql`insert into postings ${sql.insert({ entry_id: "acc-unbalanced", account_id: expenseB.id, amount: "-9" })}`
    })))
    expect(errText(balErr)).toMatch(/P0001.*dupl3_check_entry/s)
  }))
})

test("PG: posted entries and postings are immutable at the DB boundary", async () => {
  await withPg(Effect.gen(function*() {
    const ledger = yield* makeLedger(userA)
    const checking = yield* ledger.createAccount({ name: "Checking", type: "Asset", currency: "EUR" })
    const expense = yield* ledger.createAccount({ name: "Food", type: "Expense", currency: "EUR" })
    const entry = yield* ledger.post({
      date: new Date("2026-12-06"),
      description: "lunch",
      postings: [
        { accountId: expense.id, amount: L.fromString("12.5") },
        { accountId: checking.id, amount: L.fromString("-12.5") }
      ]
    })
    const sql = yield* SqlClient.SqlClient
    const updErr = yield* Effect.flip(sql`update postings set amount = 99 where entry_id = ${entry.id}`)
    expect(errText(updErr)).toMatch(/P0001.*dupl3_immutable/s)
    const delErr = yield* Effect.flip(sql`delete from entries where id = ${entry.id}`)
    expect(errText(delErr)).toMatch(/P0001.*dupl3_immutable/s)
    // Over-precise amounts are rejected by the database.
    const precErr = yield* Effect.flip(sql.withTransaction(Effect.gen(function*() {
      yield* sql`insert into entries ${sql.insert({ id: "acc-prec", user_id: userA, date: "2026-12-06", description: "z", category_id: null, reverses: null, idempotency_key: null })}`
      yield* sql`insert into postings ${sql.insert({ entry_id: "acc-prec", account_id: checking.id, amount: "1.23456" })}`
      yield* sql`insert into postings ${sql.insert({ entry_id: "acc-prec", account_id: expense.id, amount: "-1.23456" })}`
    })))
    expect(errText(precErr)).toMatch(/23514.*postings_amount_valid/s)
  }))
})

test("PG: concurrent submissions with one idempotency key post one entry", async () => {
  await withPg(Effect.gen(function*() {
    const ledger = yield* makeLedger(userA)
    const checking = yield* ledger.createAccount({ name: "Checking", type: "Asset", currency: "EUR" })
    const expense = yield* ledger.createAccount({ name: "Food", type: "Expense", currency: "EUR" })
    const submit = ledger.post({
      date: new Date("2026-12-06"),
      description: "once",
      idempotencyKey: "op-race",
      postings: [
        { accountId: expense.id, amount: L.fromString("5") },
        { accountId: checking.id, amount: L.fromString("-5") }
      ]
    })
    const results = yield* Effect.all([submit, submit, submit, submit], { concurrency: "unbounded" })
    expect(new Set(results.map((e) => e.id)).size).toBe(1)
    expect((yield* ledger.listEntries).length).toBe(1)
  }))
})

test("PG: import is all-or-nothing", async () => {
  await withPg(Effect.gen(function*() {
    const ledger = yield* makeLedger(userA)
    const checking = yield* ledger.createAccount({ name: "Checking", type: "Asset", currency: "EUR" })
    const error = yield* Effect.flip(ledger.importCsv({ accountId: checking.id, csv: "2026-12-01,ok,-1\n2026-13-01,bad,-1" }))
    expect(error._tag).toBe("CsvImportError")
    expect((yield* ledger.listEntries).length).toBe(0)
    const ok = yield* ledger.importCsv({ accountId: checking.id, csv: "2026-12-01,a,-1,Food\n2026-12-02,b,-2,Food" })
    expect(ok.count).toBe(2)
    expect((yield* ledger.listEntries).length).toBe(2)
  }))
})

test("PG: loans fall due monthly and are processed once", async () => {
  await withPg(Effect.gen(function*() {
    const ledger = yield* makeLedger(userA)
    const checking = yield* ledger.createAccount({ name: "Checking", type: "Asset", currency: "EUR" })
    const loan = yield* ledger.createLoan({ name: "Car", principal: L.fromString("1200"), annualRate: L.fromString("0.06"), months: 12, accountId: checking.id })
    const now = L.installmentDueDate(loan.startDate, 2)
    const runs = yield* Effect.all([ledger.processLoans(now), ledger.processLoans(now)], { concurrency: "unbounded" })
    expect(runs[0]!.count + runs[1]!.count).toBe(2)
    expect((yield* ledger.listLoans)[0]!.paidMonths).toBe(2)
    // Drawing + 2 installments, none of which can be reversed.
    const entries = yield* ledger.listEntries
    expect(entries.length).toBe(3)
    for (const entry of entries) {
      expect((yield* Effect.flip(ledger.reverse(entry.id)))._tag).toBe("InvalidEntry")
    }
  }))
})

test("PG: budgets and recurring payments are removed only from their own workspace", async () => {
  await withPg(Effect.gen(function*() {
    const ledgerA = yield* makeLedger(userA)
    const ledgerB = yield* makeLedger(userB)
    const checkingA = yield* ledgerA.createAccount({ name: "A checking", type: "Asset", currency: "EUR" })
    const rent = yield* ledgerA.createCategory({ name: "Loyer", accountType: "Expense", currency: "EUR" })
    const budget = yield* ledgerA.setBudget({ categoryId: rent.id, amount: L.fromString("900") })
    const payment = yield* ledgerA.addRecurring({
      description: "Loyer",
      amount: L.fromString("-800"),
      accountId: checkingA.id,
      categoryId: rent.id,
      dayOfMonth: 5
    })
    expect((yield* Effect.flip(ledgerB.removeBudget(budget.id)))._tag).toBe("UnknownBudget")
    expect((yield* Effect.flip(ledgerB.removeRecurring(payment.id)))._tag).toBe("UnknownRecurring")
    expect((yield* ledgerA.listBudgets).length).toBe(1)
    expect((yield* ledgerA.listRecurring).length).toBe(1)
    yield* ledgerA.removeBudget(budget.id)
    yield* ledgerA.removeRecurring(payment.id)
    expect((yield* ledgerA.listBudgets).length).toBe(0)
    expect((yield* ledgerA.listRecurring).length).toBe(0)
  }))
})

test("PG: re-importing an overlapping statement, even concurrently, posts each row once", async () => {
  await withPg(Effect.gen(function*() {
    const ledger = yield* makeLedger(userA)
    const checking = yield* ledger.createAccount({ name: "Compte courant", type: "Asset", currency: "EUR" })
    const csv = "Date;Libellé;Montant\n03/11/2026;CB MARCHE;-12,50\n03/11/2026;CB MARCHE;-12,50\n04/11/2026;VIR PAIE;2500"
    const results = yield* Effect.all(
      [ledger.importCsv({ accountId: checking.id, csv }), ledger.importCsv({ accountId: checking.id, csv })],
      { concurrency: 2 }
    )
    expect(results.reduce((n, r) => n + r.count, 0)).toBe(3)
    const preview = yield* ledger.previewImport({ accountId: checking.id, csv: `${csv}\n05/11/2026;CB PAIN;-3,20` })
    expect([preview.total, preview.alreadyImported]).toEqual([4, 3])
    const again = yield* ledger.importCsv({ accountId: checking.id, csv: `${csv}\n05/11/2026;CB PAIN;-3,20` })
    expect([again.count, again.skipped]).toEqual([1, 3])
    expect((yield* ledger.listEntries).length).toBe(4)
  }))
})

test("PG: category rules stay in their own workspace, one per pattern", async () => {
  await withPg(Effect.gen(function*() {
    const ledgerA = yield* makeLedger(userA)
    const ledgerB = yield* makeLedger(userB)
    const groceriesA = yield* ledgerA.createCategory({ name: "Courses", accountType: "Expense", currency: "EUR" })
    const diningA = yield* ledgerA.createCategory({ name: "Restaurants", accountType: "Expense", currency: "EUR" })
    const groceriesB = yield* ledgerB.createCategory({ name: "Courses", accountType: "Expense", currency: "EUR" })
    const ruleA = yield* ledgerA.setRule({ pattern: "Café du port", categoryId: groceriesA.id })
    const replaced = yield* ledgerA.setRule({ pattern: "CAFE DU PORT", categoryId: diningA.id })
    expect(replaced).toEqual({ id: ruleA.id, pattern: "CAFE DU PORT", categoryId: diningA.id })
    yield* ledgerB.setRule({ pattern: "cafe du port", categoryId: groceriesB.id })
    expect((yield* ledgerA.listRules).map((r) => r.categoryId)).toEqual([diningA.id])
    expect((yield* Effect.flip(ledgerB.setRule({ pattern: "marche", categoryId: groceriesA.id })))._tag).toBe("UnknownCategory")
    expect((yield* Effect.flip(ledgerB.removeRule(ruleA.id)))._tag).toBe("UnknownRule")
    // DB level: a rule pointing at another workspace's category is refused.
    const sql = yield* SqlClient.SqlClient
    const triggerErr = yield* Effect.flip(
      sql`insert into category_rules ${sql.insert({ id: "rule-cross", user_id: userB, pattern: "x", match_key: "x", category_id: groceriesA.id })}`
    )
    expect(errText(triggerErr)).toMatch(/P0001.*dupl3_workspace_refs/s)
    yield* ledgerA.removeRule(ruleA.id)
    expect(yield* ledgerA.listRules).toEqual([])
    expect((yield* ledgerB.listRules).length).toBe(1)
  }))
})
