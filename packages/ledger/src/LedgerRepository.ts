import { type Array as Arr, type Effect, Schema } from "effect"
import type { Account } from "./Account.ts"
import type { Amount } from "./Amount.ts"
import type { Budget } from "./Budget.ts"
import type { CategoryRule } from "./Rule.ts"
import type { Category } from "./Category.ts"
import type { EntryStatus, JournalEntry } from "./Entry.ts"
import type { Loan } from "./Loan.ts"
import type { RecurringPayment } from "./Recurring.ts"
import type { Workspace } from "./Workspace.ts"

// Payload of the defect raised when the storage itself fails (connection
// lost, unexpected constraint violation...). It is not a domain error: the
// HTTP layer answers it with a 500.
export class StoreError extends Schema.TaggedError<StoreError>()("StoreError", {
  reason: Schema.String
}) {}

// One posting with the facts the COBOL computations need.
export interface PostingRecord {
  readonly accountId: string
  readonly amount: Amount
  readonly date: Date
  readonly reconciled: boolean
}

// Storage of one workspace. It holds no business rule: `Ledger.make`
// validates everything before writing. Every write is atomic, and the entry
// writes are idempotent: an entry whose idempotency key or reversal target is
// already taken is not stored again, the entry already stored is returned in
// its place. Infrastructure failures are defects, never typed errors.
export interface LedgerRepository {
  readonly workspace: Workspace

  readonly listAccounts: Effect.Effect<ReadonlyArray<Account>>
  readonly insertAccount: (account: Account) => Effect.Effect<void>

  readonly listCategories: Effect.Effect<ReadonlyArray<Category>>
  // Stores the category and its backing account together, unless a category
  // with the same name (case-insensitive) exists: that one is returned with
  // `created: false`.
  readonly insertCategory: (
    category: Category,
    account: Account
  ) => Effect.Effect<{ readonly category: Category; readonly created: boolean }>

  readonly listEntries: Effect.Effect<ReadonlyArray<EntryStatus>>
  readonly findEntry: (entryId: string) => Effect.Effect<EntryStatus | undefined>
  readonly findByIdempotencyKey: (key: string) => Effect.Effect<JournalEntry | undefined>
  // The given idempotency keys that an entry already holds.
  readonly findTakenKeys: (keys: ReadonlyArray<string>) => Effect.Effect<ReadonlySet<string>>
  readonly findReversalOf: (entryId: string) => Effect.Effect<JournalEntry | undefined>
  // All or nothing; returns, for each entry, the entry actually stored.
  readonly insertEntries: (
    entries: Arr.NonEmptyReadonlyArray<JournalEntry>
  ) => Effect.Effect<ReadonlyArray<JournalEntry>>
  // Returns false when the entry does not exist in this workspace.
  readonly setReconciled: (entryId: string, reconciled: boolean) => Effect.Effect<boolean>
  readonly listPostings: Effect.Effect<ReadonlyArray<PostingRecord>>

  readonly listBudgets: Effect.Effect<ReadonlyArray<Budget>>
  // One budget per category: an existing budget keeps its id.
  readonly upsertBudget: (budget: Budget) => Effect.Effect<Budget>
  // Returns false when the budget does not exist in this workspace.
  readonly deleteBudget: (budgetId: string) => Effect.Effect<boolean>
  readonly listRules: Effect.Effect<ReadonlyArray<CategoryRule>>
  // One rule per pattern, compared by `matchKey`: an existing rule keeps its
  // id and takes the new pattern text and category.
  readonly upsertRule: (rule: CategoryRule) => Effect.Effect<CategoryRule>
  // Returns false when the rule does not exist in this workspace.
  readonly deleteRule: (ruleId: string) => Effect.Effect<boolean>

  readonly listRecurring: Effect.Effect<ReadonlyArray<RecurringPayment>>
  readonly insertRecurring: (payment: RecurringPayment) => Effect.Effect<void>
  // Stops future occurrences; entries already posted stay. Returns false when
  // the payment does not exist in this workspace.
  readonly deleteRecurring: (paymentId: string) => Effect.Effect<boolean>
  // Stores one occurrence's entry and moves the payment's next date forward
  // (never backward), atomically.
  readonly recordOccurrence: (
    entry: JournalEntry,
    paymentId: string,
    nextDate: Date
  ) => Effect.Effect<JournalEntry>

  readonly listLoans: Effect.Effect<ReadonlyArray<Loan>>
  // Stores the liability account, the loan with its schedule and the drawing
  // entry, atomically.
  readonly insertLoan: (loan: Loan, liabilityAccount: Account, drawing: JournalEntry) => Effect.Effect<void>
  // Stores one installment's entry and raises the loan's paid months to
  // `installment` (never lowers them), atomically.
  readonly recordInstallment: (
    entry: JournalEntry,
    loanId: string,
    installment: number
  ) => Effect.Effect<JournalEntry>
}
