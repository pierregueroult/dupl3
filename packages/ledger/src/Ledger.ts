import { Context, Effect, Layer, Ref } from "effect"
import * as Amount from "./Amount.ts"
import { Account, NewAccount, UnknownAccount } from "./Account.ts"
import { InvalidEntry, JournalEntry, NewEntry, UnbalancedEntry } from "./Entry.ts"
import { Cobol, CobolError } from "./Cobol.ts"

export type PostError = UnbalancedEntry | InvalidEntry | UnknownAccount

// The double-entry journal. Posted entries are immutable: a correction is a
// new entry with `reverses` pointing at the original.
export class Ledger extends Context.Service<Ledger, {
  readonly createAccount: (input: NewAccount) => Effect.Effect<Account>
  readonly listAccounts: Effect.Effect<ReadonlyArray<Account>>
  readonly post: (entry: NewEntry) => Effect.Effect<JournalEntry, PostError>
  readonly listEntries: Effect.Effect<ReadonlyArray<JournalEntry>>
  readonly balances: Effect.Effect<
    ReadonlyArray<{ readonly accountId: string; readonly balance: Amount.Amount }>,
    CobolError
  >
}>()("dupl3/Ledger") {
  // In-memory implementation. PostgreSQL becomes the authoritative store
  // behind this same service interface.
  static readonly layerMemory = Layer.effect(
    Ledger,
    Effect.gen(function*() {
      const accounts = yield* Ref.make<ReadonlyArray<Account>>([])
      const entries = yield* Ref.make<ReadonlyArray<JournalEntry>>([])
      const cobol = yield* Cobol

      const createAccount = (input: NewAccount): Effect.Effect<Account> =>
        Effect.gen(function*() {
          const account: Account = { id: crypto.randomUUID(), ...input }
          yield* Ref.update(accounts, (list) => [...list, account])
          return account
        })

      const listAccounts = Ref.get(accounts)
      const listEntries = Ref.get(entries)

      const post = (input: NewEntry): Effect.Effect<JournalEntry, PostError> =>
        Effect.gen(function*() {
          const entry: JournalEntry = { id: crypto.randomUUID(), ...input }
          if (entry.postings.length < 2) {
            return yield* new InvalidEntry({
              entryId: entry.id,
              reason: "an entry needs at least two postings"
            })
          }
          const known = new Set((yield* Ref.get(accounts)).map((a) => a.id))
          for (const posting of entry.postings) {
            if (!known.has(posting.accountId)) {
              return yield* new UnknownAccount({ accountId: posting.accountId })
            }
          }
          const total = Amount.sumAll(entry.postings.map((p) => p.amount))
          if (!Amount.isZero(total)) {
            return yield* new UnbalancedEntry({
              entryId: entry.id,
              difference: Amount.format(total)
            })
          }
          yield* Ref.update(entries, (list) => [...list, entry])
          return entry
        })

      const balances = Effect.gen(function*() {
        const all = yield* Ref.get(entries)
        const csv = all
          .flatMap((entry) => entry.postings)
          .map((posting) => `${posting.accountId},${Amount.format(posting.amount)}`)
          .join("\n")
        return yield* cobol.balancesFromCsv(csv)
      })

      return Ledger.of({ createAccount, listAccounts, post, listEntries, balances })
    })
  ).pipe(Layer.provide(Cobol.layer))
}
