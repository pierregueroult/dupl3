import * as L from "@dupl3/ledger"
import { Effect, Layer, Ref } from "effect"
import { SqlClient } from "effect/sql"
import { makePg } from "./LedgerPg.ts"

type LedgerService = ReturnType<typeof L.Ledger.of>

// PostgreSQL-backed LedgerStore: one ledger per user, read/written in PG.
export const makeStorePg = Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  const cobol = yield* L.Cobol
  const cache = yield* Ref.make(new Map<string, LedgerService>())
  const forUser = (userId: string): Effect.Effect<LedgerService, L.StoreError> =>
    Effect.gen(function*() {
      const existing = (yield* Ref.get(cache)).get(userId)
      if (existing !== undefined) return existing
      const ledger = yield* makePg(userId).pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.provideService(L.Cobol, cobol)
      )
      yield* Ref.update(cache, (map) => new Map(map).set(userId, ledger))
      return ledger
    })
  return { forUser }
})

export const storeLayerPg = Layer.effect(L.LedgerStore, makeStorePg as any).pipe(
  Layer.provide(L.Cobol.layer)
)
