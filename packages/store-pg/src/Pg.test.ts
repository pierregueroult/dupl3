import { expect, test } from "bun:test"
import * as A from "@dupl3/auth"
import * as L from "@dupl3/ledger"
import { Effect } from "effect"
import { SqlClient } from "effect/sql"
import { makePgAuthRepository } from "./PgAuthRepository.ts"
import { pgLedger, runPgTest } from "./testing.ts"

test("migrations create the schema", async () => {
  await runPgTest(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const tables = yield* sql<{ readonly table_name: string }>`select table_name from information_schema.tables where table_schema = 'public' order by 1`
    const names = tables.map((t) => t.table_name)
    for (const t of ["users", "auth_sessions", "accounts", "categories", "entries", "postings", "budgets", "recurring_payments", "loans", "loan_schedule", "reconciled_entries"]) {
      expect(names).toContain(t)
    }
    expect(names).not.toContain("sessions")
  }))
})

test("auth PG: register, login, authenticate, logout; tokens stored hashed", async () => {
  await runPgTest(Effect.gen(function*() {
    const auth = yield* Effect.flatMap(makePgAuthRepository, A.Auth.make)
    const { user, token } = yield* auth.register({ email: "PGtest@x.co", password: "password123" })
    expect(user.email).toBe("pgtest@x.co")
    expect((yield* auth.authenticate(token)).id).toBe(user.id)
    const sql = yield* SqlClient.SqlClient
    const stored = yield* sql<{ readonly token_hash: string }>`select token_hash from auth_sessions`
    expect(stored.map((s) => s.token_hash)).not.toContain(token)
    const again = yield* auth.login({ email: "pgtest@x.co", password: "password123" })
    expect(again.user.id).toBe(user.id)
    yield* auth.logout(token)
    const err = yield* Effect.flip(auth.authenticate(token))
    expect(err._tag).toBe("Unauthorized")
  }))
})

test("auth PG: concurrent registrations of one email create one account", async () => {
  await runPgTest(Effect.gen(function*() {
    const auth = yield* Effect.flatMap(makePgAuthRepository, A.Auth.make)
    const attempt = Effect.result(auth.register({ email: "race@x.co", password: "password123" }))
    const results = yield* Effect.all([attempt, attempt, attempt], { concurrency: "unbounded" })
    expect(results.filter((r) => r._tag === "Success").length).toBe(1)
    expect((yield* auth.listUsers).length).toBe(1)
  }))
})

test("ledger PG: account, balanced post, balances via COBOL, persistence across instances", async () => {
  await runPgTest(Effect.gen(function*() {
    const userId = "pgtest-user-ledger"
    const ledger = yield* pgLedger(userId)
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
    const err = yield* Effect.flip(ledger.post({
      date: new Date("2026-12-06"),
      description: "bad",
      postings: [
        { accountId: food.accountId, amount: L.fromString("1") },
        { accountId: checking.id, amount: L.fromString("-2") }
      ]
    }))
    expect(err._tag).toBe("UnbalancedEntry")
    // A fresh instance reads the same data from PG.
    const ledger2 = yield* pgLedger(userId)
    const entries = yield* ledger2.listEntries
    expect(entries.length).toBe(1)
    expect(entries[0]!.description).toBe("PG groceries")
    const byId = new Map((yield* ledger2.balances).map((b) => [b.accountId, L.format(b.balance)]))
    expect(byId.get(checking.id)).toBe("-42.1")
    expect(byId.get(food.accountId)).toBe("42.1")
    const summary = yield* ledger2.summary
    expect(L.format(summary.assets)).toBe("-42.1")
    expect(L.format(summary.expenses)).toBe("42.1")
  }))
})
