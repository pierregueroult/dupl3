import { expect, test } from "bun:test"
import { BunServices } from "@effect/platform-bun"
import * as L from "@dupl3/ledger"
import * as A from "@dupl3/auth"
import { Effect, Layer } from "effect"
import { SqlClient } from "effect/sql"
import { makeAuthPg } from "./AuthPg.ts"
import { makePg } from "./LedgerPg.ts"
import { migrations, PgLive } from "./Pg.ts"

const PgTest = Layer.mergeAll(PgLive, BunServices.layer)

const withPg = <A_, E, R>(effect: Effect.Effect<A_, E, R>) =>
  Effect.runPromise(Effect.provide(effect, PgTest) as Effect.Effect<A_, E>)

// Test cleanup must bypass the immutability triggers (they guard real data).
const cleanup = Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  yield* sql.unsafe("alter table entries disable trigger entries_immutable")
  yield* sql.unsafe("alter table postings disable trigger postings_immutable")
  yield* sql.unsafe("alter table entries disable trigger entries_balanced")
  yield* sql`delete from users where email like 'pgtest%'`
  yield* sql`delete from entries where user_id like 'pgtest-%'`
  yield* sql`delete from accounts where user_id like 'pgtest-%'`
  yield* sql.unsafe("alter table entries enable trigger entries_immutable")
  yield* sql.unsafe("alter table postings enable trigger postings_immutable")
  yield* sql.unsafe("alter table entries enable trigger entries_balanced")
})

test("migrations create the schema", async () => {
  await withPg(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* migrations
    const tables = yield* sql`select table_name from information_schema.tables where table_schema = 'public' order by 1`
    const names = (tables as any[]).map((t) => t.table_name)
    for (const t of ["users", "sessions", "accounts", "categories", "entries", "postings", "budgets", "recurring_payments", "loans", "loan_schedule", "reconciled_entries"]) {
      expect(names).toContain(t)
    }
  }))
})

test("auth PG: register, login, authenticate, logout", async () => {
  await withPg(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* migrations
    yield* cleanup
    const auth = yield* Effect.provide(makeAuthPg, Layer.succeed(SqlClient.SqlClient, sql) as any)
    const { user, token } = yield* auth.register({ email: "pgtest@x.co", password: "password123" })
    expect(user.email).toBe("pgtest@x.co")
    expect((yield* auth.authenticate(token)).id).toBe(user.id)
    const again = yield* auth.login({ email: "pgtest@x.co", password: "password123" })
    expect(again.user.id).toBe(user.id)
    yield* auth.logout(token)
    const err = yield* Effect.flip(auth.authenticate(token))
    expect(err._tag).toBe("Unauthorized")
  }))
})

test("ledger PG: account, balanced post, balances via COBOL, persistence across instances", async () => {
  await withPg(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* migrations
    const userId = "pgtest-user-ledger"
    yield* cleanup
    const ledger = yield* Effect.provide(
      makePg(userId),
      Layer.mergeAll(Layer.succeed(SqlClient.SqlClient, sql), L.Cobol.layer.pipe(Layer.provide(BunServices.layer)))
    )
    const checking = yield* ledger.createAccount({ name: "PG checking", type: "Asset", currency: "EUR" })
    const food = yield* ledger.createCategory({ name: "PG food", accountType: "Expense", currency: "EUR" })
    yield* ledger.post({
      date: new Date("2026-12-06"),
      description: "PG groceries",
      categoryId: food.id,
      postings: [
        { accountId: food.accountId, amount: L.fromString("42.10") },
        { accountId: checking.id, amount: L.fromString("-42.10") }
      ]
    })
    // unbalanced rejected
    const err = yield* Effect.flip(ledger.post({
      date: new Date("2026-12-06"),
      description: "bad",
      postings: [
        { accountId: food.accountId, amount: L.fromString("1") },
        { accountId: checking.id, amount: L.fromString("-2") }
      ]
    }))
    expect(err._tag).toBe("UnbalancedEntry")
    // a fresh instance reads the same data from PG
    const ledger2 = yield* Effect.provide(
      makePg(userId),
      Layer.mergeAll(Layer.succeed(SqlClient.SqlClient, sql), L.Cobol.layer.pipe(Layer.provide(BunServices.layer)))
    )
    const entries = yield* ledger2.listEntries
    expect(entries.length).toBe(1)
    expect(entries[0]!.description).toBe("PG groceries")
    const balances = yield* ledger2.balances
    const byId = new Map(balances.map((b) => [b.accountId, L.format(b.balance)]))
    expect(byId.get(checking.id)).toBe("-42.1")
    expect(byId.get(food.accountId)).toBe("42.1")
    const summary = yield* ledger2.summary
    expect(L.format(summary.assets)).toBe("-42.1")
    expect(L.format(summary.expenses)).toBe("42.1")
  }))
})
