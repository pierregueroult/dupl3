import { Effect } from "effect"
import type { Context } from "effect"
import { type Account, type Currency, UnknownAccount } from "../Account.ts"
import * as Amount from "../Amount.ts"
import { type Category, UnknownCategory } from "../Category.ts"
import type { Cobol, CobolError } from "../Cobol.ts"
import { formatIsoDay } from "../Day.ts"
import { InvalidEntry, type JournalEntry, UnbalancedEntry } from "../Entry.ts"
import type { LedgerRepository, PostingRecord } from "../LedgerRepository.ts"
import type { PostedEntries } from "../Reports.ts"

export type PostError = UnbalancedEntry | InvalidEntry | UnknownAccount | UnknownCategory | CobolError

export type CobolService = Context.Service.Shape<typeof Cobol>

// Inputs of the COBOL programs, built from the stored postings.
export const balancesCsv = (postings: ReadonlyArray<PostingRecord>): string =>
  postings.map((p) => `${p.accountId},${Amount.format(p.amount)},${p.reconciled ? "1" : "0"}`).join("\n")
export const datedPostingsCsv = (postings: ReadonlyArray<PostingRecord>): string =>
  postings.map((p) => `P,${p.accountId},${Amount.format(p.amount)},${formatIsoDay(p.date)}`).join("\n")

// Structure and references of one entry, against known ids.
const checkStructure = (
  entry: JournalEntry,
  accountIds: ReadonlySet<string>,
  categoryIds: ReadonlySet<string>
): InvalidEntry | UnknownAccount | UnknownCategory | undefined => {
  if (entry.postings.length < 2) {
    return new InvalidEntry({ entryId: entry.id, reason: "an entry needs at least two postings" })
  }
  if (new Set(entry.postings.map((p) => p.accountId)).size !== entry.postings.length) {
    return new InvalidEntry({ entryId: entry.id, reason: "an account may appear only once per entry" })
  }
  const unknown = entry.postings.find((p) => !accountIds.has(p.accountId))
  if (unknown !== undefined) return new UnknownAccount({ accountId: unknown.accountId })
  if (entry.categoryId !== undefined && !categoryIds.has(entry.categoryId)) {
    return new UnknownCategory({ categoryId: entry.categoryId })
  }
  return undefined
}

// What every part of the ledger shares: the storage, COBOL, lookups that
// fail with a typed error and entry validation.
export const makeCore = (repository: LedgerRepository, cobol: CobolService) => {
  const requireAccount = (accountId: string): Effect.Effect<Account, UnknownAccount> =>
    Effect.flatMap(repository.listAccounts, (accounts) => {
      const account = accounts.find((a) => a.id === accountId)
      return account !== undefined ? Effect.succeed(account) : Effect.fail(new UnknownAccount({ accountId }))
    })

  const requireCategory = (categoryId: string): Effect.Effect<Category, UnknownCategory> =>
    Effect.flatMap(repository.listCategories, (categories) => {
      const category = categories.find((c) => c.id === categoryId)
      return category !== undefined ? Effect.succeed(category) : Effect.fail(new UnknownCategory({ categoryId }))
    })

  // Finds a category by name, creating it (with its backing account) when
  // it does not exist yet.
  const findOrCreateCategory = (name: string, accountType: "Expense" | "Income", currency: Currency) =>
    Effect.gen(function*() {
      const accountId = crypto.randomUUID()
      const { category } = yield* repository.insertCategory(
        { id: crypto.randomUUID(), name, accountId },
        { id: accountId, name, type: accountType, currency }
      )
      return category
    })

  // Checks entries without writing them: structure and references in
  // TypeScript, then balance, amount syntax/scale and overflow of every
  // entry in a single validate.cob run. The first invalid entry fails.
  const validateAgainst = (
    entries: ReadonlyArray<JournalEntry>,
    accountIds: ReadonlySet<string>,
    categoryIds: ReadonlySet<string>
  ): Effect.Effect<void, PostError> =>
    Effect.gen(function*() {
      for (const entry of entries) {
        const invalid = checkStructure(entry, accountIds, categoryIds)
        if (invalid !== undefined) return yield* invalid
      }
      const results = yield* cobol.validateEntries(entries.map((entry) => ({
        id: entry.id,
        postings: entry.postings.map((p) => ({ accountId: p.accountId, amount: Amount.format(p.amount) }))
      })))
      for (const [i, validation] of results.entries()) {
        const entry = entries[i]!
        if (validation.status === "UNBALANCED") {
          return yield* new UnbalancedEntry({
            entryId: entry.id,
            difference: validation.difference ?? Amount.format(Amount.sumAll(entry.postings.map((p) => p.amount)))
          })
        }
        if (validation.status !== "OK") {
          return yield* new InvalidEntry({ entryId: entry.id, reason: validation.reason ?? validation.status })
        }
      }
    })

  // Validates entries against the stored accounts and categories.
  const validateStored = (entries: ReadonlyArray<JournalEntry>): Effect.Effect<void, PostError> =>
    Effect.gen(function*() {
      const accountIds = new Set((yield* repository.listAccounts).map((a) => a.id))
      const categoryIds = new Set((yield* repository.listCategories).map((c) => c.id))
      return yield* validateAgainst(entries, accountIds, categoryIds)
    })

  // Validates every pending entry in one COBOL run, then records them in
  // order. Only the entries this call created are reported: a concurrent
  // run that recorded the same occurrence first returns its own entry.
  const recordValidated = <T extends { readonly entry: JournalEntry }>(
    pending: ReadonlyArray<T>,
    record: (item: T) => Effect.Effect<JournalEntry>
  ): Effect.Effect<PostedEntries, PostError> =>
    Effect.gen(function*() {
      if (pending.length === 0) return { count: 0, entries: [] }
      yield* validateStored(pending.map((p) => p.entry))
      const created: JournalEntry[] = []
      for (const item of pending) {
        const stored = yield* record(item)
        if (stored.id === item.entry.id) created.push(stored)
      }
      return { count: created.length, entries: created }
    })

  return {
    repository,
    cobol,
    requireAccount,
    requireCategory,
    findOrCreateCategory,
    validateAgainst,
    validateStored,
    recordValidated
  }
}

export type LedgerCore = ReturnType<typeof makeCore>

// A storage operation that reports whether it found its target, turned into
// a typed error when it did not.
export const orFail = <E>(found: Effect.Effect<boolean>, error: () => E): Effect.Effect<void, E> =>
  Effect.flatMap(found, (ok) => (ok ? Effect.void : Effect.fail(error())))
