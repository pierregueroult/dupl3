import { Effect } from "effect"
import type { Account, NewAccount } from "../Account.ts"
import * as Amount from "../Amount.ts"
import { type Category, DuplicateCategory, type NewCategory } from "../Category.ts"
import { type JournalEntry, type NewEntry, UnknownEntry } from "../Entry.ts"
import { type LedgerCore, orFail, type PostError } from "./Core.ts"

// Accounts, categories and the journal itself. Posted entries are
// immutable: a correction is a new entry with `reverses` set.
export const makeJournal = ({ repository, validateStored }: LedgerCore) => {
  const createAccount = (input: NewAccount): Effect.Effect<Account> =>
    Effect.gen(function*() {
      const account: Account = { id: crypto.randomUUID(), ...input }
      yield* repository.insertAccount(account)
      return account
    })

  const createCategory = (input: NewCategory): Effect.Effect<Category, DuplicateCategory> =>
    Effect.gen(function*() {
      const accountId = crypto.randomUUID()
      const { category, created } = yield* repository.insertCategory(
        { id: crypto.randomUUID(), name: input.name, accountId },
        { id: accountId, name: input.name, type: input.accountType, currency: input.currency }
      )
      if (!created) return yield* new DuplicateCategory({ name: input.name })
      return category
    })

  const storeEntry = (entry: JournalEntry) =>
    Effect.map(repository.insertEntries([entry]), (stored) => stored[0] ?? entry)

  const post = (input: NewEntry): Effect.Effect<JournalEntry, PostError> =>
    Effect.gen(function*() {
      if (input.idempotencyKey !== undefined) {
        const existing = yield* repository.findByIdempotencyKey(input.idempotencyKey)
        if (existing !== undefined) return existing
      }
      const entry: JournalEntry = { id: crypto.randomUUID(), ...input }
      yield* validateStored([entry])
      return yield* storeEntry(entry)
    })

  const reverse = (entryId: string): Effect.Effect<JournalEntry, UnknownEntry | PostError> =>
    Effect.gen(function*() {
      const original = yield* repository.findEntry(entryId)
      if (original === undefined) return yield* new UnknownEntry({ entryId })
      const existing = yield* repository.findReversalOf(entryId)
      if (existing !== undefined) return existing
      const reversal: JournalEntry = {
        id: crypto.randomUUID(),
        date: new Date(),
        description: `Reversal: ${original.description}`,
        postings: original.postings.map((p) => ({ accountId: p.accountId, amount: Amount.negate(p.amount) })),
        ...(original.categoryId !== undefined ? { categoryId: original.categoryId } : {}),
        reverses: entryId
      }
      yield* validateStored([reversal])
      return yield* storeEntry(reversal)
    })

  const setReconciled = (entryId: string, reconciled: boolean): Effect.Effect<void, UnknownEntry> =>
    orFail(repository.setReconciled(entryId, reconciled), () => new UnknownEntry({ entryId }))

  return {
    createAccount,
    listAccounts: repository.listAccounts,
    createCategory,
    listCategories: repository.listCategories,
    post,
    reverse,
    listEntries: repository.listEntries,
    reconcile: (entryId: string) => setReconciled(entryId, true),
    unreconcile: (entryId: string) => setReconciled(entryId, false)
  }
}
