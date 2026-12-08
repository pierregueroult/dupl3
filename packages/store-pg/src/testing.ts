import { BunServices } from "@effect/platform-bun"
import * as L from "@dupl3/ledger"
import { Effect, Layer } from "effect"
import { SqlClient } from "effect/sql"
import { makePgLedgerRepository } from "./PgLedgerRepository.ts"
import { migrations, pgLayer } from "./Pg.ts"

// Test support. Tests run against a dedicated database, never the dev one:
// they wipe it before each test.
const testDatabase = process.env.DUPL3_TEST_PGDATABASE ?? "dupl3_test"
if (!testDatabase.endsWith("_test")) {
  throw new Error(`refusing to run PostgreSQL tests on "${testDatabase}": its name must end with _test`)
}

const TestLayer = Layer.mergeAll(
  pgLayer(testDatabase),
  BunServices.layer,
  L.Cobol.layer.pipe(Layer.provide(BunServices.layer))
)

const resetDatabase = Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  yield* migrations
  // TRUNCATE fires no row trigger: the immutability triggers stay enabled.
  yield* sql.unsafe(
    "truncate users, workspaces, auth_sessions, accounts, categories, entries, postings, reconciled_entries, budgets, category_rules, recurring_payments, loans, loan_schedule cascade"
  )
})

export const runPgTest = <A, E>(effect: Effect.Effect<A, E, SqlClient.SqlClient | L.Cobol>): Promise<A> =>
  Effect.runPromise(Effect.provide(Effect.andThen(resetDatabase, effect), TestLayer))

export const pgLedger = (userId: string) =>
  Effect.flatMap(makePgLedgerRepository(userId), L.Ledger.make)
