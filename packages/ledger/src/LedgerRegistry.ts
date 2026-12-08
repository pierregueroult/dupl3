import { Context, Effect, Layer, Ref, Semaphore } from "effect"
import { Cobol } from "./Cobol.ts"
import { Ledger } from "./Ledger.ts"
import type { LedgerRepository } from "./LedgerRepository.ts"
import { makeMemoryRepository } from "./MemoryRepository.ts"

type LedgerService = Ledger["Service"]

// The ledger of each user (one workspace per user), built on first use and
// shared across requests.
export class LedgerRegistry extends Context.Service<LedgerRegistry, {
  readonly forUser: (userId: string) => Effect.Effect<LedgerService>
}>()("dupl3/LedgerRegistry") {
  // A registry over any storage: `repositoryFor` opens one user's workspace.
  static readonly make = (repositoryFor: (userId: string) => Effect.Effect<LedgerRepository>) =>
    Effect.gen(function*() {
      const cobol = yield* Cobol
      const cache = yield* Ref.make(new Map<string, LedgerService>())
      // Serialized so two first requests of one user build a single ledger.
      const lock = yield* Semaphore.make(1)
      const forUser = (userId: string): Effect.Effect<LedgerService> =>
        lock.withPermits(1)(Effect.gen(function*() {
          const existing = (yield* Ref.get(cache)).get(userId)
          if (existing !== undefined) return existing
          const repository = yield* repositoryFor(userId)
          const ledger = yield* Ledger.make(repository).pipe(Effect.provideService(Cobol, cobol))
          yield* Ref.update(cache, (map) => new Map(map).set(userId, ledger))
          return ledger
        }))
      return LedgerRegistry.of({ forUser })
    })

  // In-memory workspaces (dev without PostgreSQL, tests).
  static readonly layerMemory = Layer.effect(
    LedgerRegistry,
    LedgerRegistry.make((userId) => makeMemoryRepository({ id: userId, name: "Personal workspace" }))
  ).pipe(Layer.provide(Cobol.layer))
}
