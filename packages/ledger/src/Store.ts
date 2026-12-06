import { Context, Effect, Layer, Ref } from "effect"
import { Cobol } from "./Cobol.ts"
import { Ledger } from "./Ledger.ts"

type LedgerService = ReturnType<typeof Ledger.of>

// One isolated ledger (workspace) per user, built lazily and shared across
// requests. PostgreSQL will back this store behind the same interface.
export class LedgerStore extends Context.Service<LedgerStore, {
  readonly forUser: (userId: string) => Effect.Effect<LedgerService>
}>()("dupl3/LedgerStore") {
  static readonly layer = Layer.effect(
    LedgerStore,
    Effect.gen(function*() {
      const cache = yield* Ref.make(new Map<string, LedgerService>())
      const cobol = yield* Cobol
      const forUser = (userId: string): Effect.Effect<LedgerService> =>
        Effect.gen(function*() {
          const existing = (yield* Ref.get(cache)).get(userId)
          if (existing !== undefined) return existing
          const ledger = yield* Ledger.makeMemory.pipe(Effect.provideService(Cobol, cobol))
          yield* Ref.update(cache, (map) => new Map(map).set(userId, ledger))
          return ledger
        })
      return LedgerStore.of({ forUser })
    })
  ).pipe(Layer.provide(Cobol.layer))
}
