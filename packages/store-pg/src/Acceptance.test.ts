import { expect, test } from "bun:test"
import { BunServices } from "@effect/platform-bun"
import * as L from "@dupl3/ledger"
import { Effect, Layer } from "effect"
import { SqlClient } from "effect/sql"
import { makePg } from "./LedgerPg.ts"
import { migrations, PgLive } from "./Pg.ts"

const PgTest = Layer.mergeAll(PgLive, BunServices.layer, L.Cobol.layer.pipe(Layer.provide(BunServices.layer)))

const withPg = <A_, E, R>(effect: Effect.Effect<A_, E, R>) =>
  Effect.runPromise(Effect.provide(effect, PgTest) as Effect.Effect<A_, E>)

// Test cleanup must bypass the immutability triggers (they guard real data).
const cleanup = Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  yield* sql.unsafe("alter table entries disable trigger entries_immutable")
  yield* sql.unsafe("alter table postings disable trigger postings_immutable")
  yield* sql.unsafe("alter table entries disable trigger entries_balanced")
  yield* sql`delete from entries where user_id like 'acc-%'`
  yield* sql`delete from accounts where user_id like 'acc-%'`
  yield* sql.unsafe("alter table entries enable trigger entries_immutable")
  yield* sql.unsafe("alter table postings enable trigger postings_immutable")
  yield* sql.unsafe("alter table entries enable trigger entries_balanced")
})

// SqlError wraps the PG reason in `cause`; surface it for assertions.
const errText = (e: unknown): string => {
  const c = (e as any)?.cause
  return `${String(e)} ${c?.message ?? ""} ${JSON.stringify(c ?? {})}`
}

const userA = "acc-user-a"
const userB = "acc-user-b"

const makeLedger = (userId: string) =>
  Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    return yield* makePg(userId).pipe(
      Effect.provide(Layer.mergeAll(Layer.succeed(SqlClient.SqlClient, sql), L.Cobol.layer.pipe(Layer.provide(BunServices.layer))))
    )
  })

// Milestone 01 acceptance scenario, persisted in PostgreSQL.
test("acceptance scenario on PostgreSQL", async () => {
  await withPg(Effect.gen(function*() {
    yield* migrations
    yield* cleanup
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
        categoryId,
        idempotencyKey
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

test("PG: atomicity — a failed post leaves no partial rows", async () => {
  await withPg(Effect.gen(function*() {
    yield* migrations
    yield* cleanup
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
    const rows = yield* sql`select count(*)::int as n from postings p join entries e on e.id = p.entry_id where e.user_id = ${userA}`
    expect((rows as any[])[0].n).toBe(0)
  }))
})

test("PG: workspace isolation — no cross-workspace references, at app and DB level", async () => {
  await withPg(Effect.gen(function*() {
    yield* migrations
    yield* cleanup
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
    yield* migrations
    yield* cleanup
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
