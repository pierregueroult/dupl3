import { Effect } from "effect"
import type { Account, NewAccount } from "../Account.ts"
import * as Amount from "../Amount.ts"
import { type Category, DuplicateCategory, type NewCategory } from "../Category.ts"
import { InvalidEntry, type JournalEntry, type NewEntry, UnknownEntry } from "../Entry.ts"
import { isLoanEntryKey } from "../Loan.ts"
import { type LedgerCore, orFail, type PostError } from "./Core.ts"

const RESERVED_KEY_PREFIXES = ["import:", "recurring:", "loan:"]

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

  // Keys under the prefixes the ledger gives its own entries (statement
  // rows, recurring occurrences, loan drawings and installments) are not
  // accepted from a client: such a key would stand for an occurrence that
  // was never posted, or make an ordinary entry look like a loan's.
  const post = (input: NewEntry): Effect.Effect<JournalEntry, PostError> =>
    Effect.gen(function*() {
      const key = input.idempotencyKey
      if (key !== undefined && RESERVED_KEY_PREFIXES.some((prefix) => key.startsWith(prefix))) {
        return yield* new InvalidEntry({ entryId: "", reason: `an idempotency key may not start with "${key.slice(0, key.indexOf(":") + 1)}"` })
      }
      if (input.idempotencyKey !== undefined) {
        const existing = yield* repository.findByIdempotencyKey(input.idempotencyKey)
        if (existing !== undefined) return existing
      }
      const entry: JournalEntry = { id: crypto.randomUUID(), ...input }
      yield* validateStored([entry])
      return yield* storeEntry(entry)
    })

  // A loan's drawing and installments follow its stored schedule: reversing
  // one would leave the loan repaid (or owed) on paper only, and its next
  // installments would never come back.
  const reverse = (entryId: string): Effect.Effect<JournalEntry, UnknownEntry | PostError> =>
    Effect.gen(function*() {
      const original = yield* repository.findEntry(entryId)
      if (original === undefined) return yield* new UnknownEntry({ entryId })
      const existing = yield* repository.findReversalOf(entryId)
      if (existing !== undefined) return existing
      const loans = yield* repository.listLoans
      if (loans.some((loan) => isLoanEntryKey(loan.id, original.idempotencyKey))) {
        return yield* new InvalidEntry({ entryId, reason: "a loan's drawing and repayments cannot be reversed" })
      }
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
