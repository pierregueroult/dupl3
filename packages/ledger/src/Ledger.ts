import { Context, Effect, Layer } from "effect"
import type { Account, NewAccount, UnknownAccount } from "./Account.ts"
import type { Budget, BudgetStatus, InvalidBudget, NewBudget, UnknownBudget } from "./Budget.ts"
import type { Category, DuplicateCategory, NewCategory, UnknownCategory } from "./Category.ts"
import { Cobol, type CobolError } from "./Cobol.ts"
import type { EntryStatus, JournalEntry, NewEntry, UnknownEntry } from "./Entry.ts"
import type { LedgerRepository } from "./LedgerRepository.ts"
import type { InvalidLoan, Loan, NewLoan } from "./Loan.ts"
import { makeMemoryRepository } from "./MemoryRepository.ts"
import type { InvalidRecurring, NewRecurringPayment, RecurringPayment, UnknownRecurring } from "./Recurring.ts"
import type {
  AccountBalance,
  AccountForecast,
  CategoryTotal,
  ImportPreview,
  ImportedStatement,
  LedgerSummary,
  PostedEntries,
  ReconciliationStatus,
  TrialBalance
} from "./Reports.ts"
import type { CategoryRule, InvalidRule, NewCategoryRule, UnknownRule } from "./Rule.ts"
import type { CsvImportError } from "./Statement.ts"
import type { Workspace } from "./Workspace.ts"
import { makeCore, type PostError } from "./ledger/Core.ts"
import { makeImport, type StatementInput } from "./ledger/Import.ts"
import { makeJournal } from "./ledger/Journal.ts"
import { makePlanning } from "./ledger/Planning.ts"
import { makeReporting } from "./ledger/Reporting.ts"
import { makeSchedules } from "./ledger/Schedules.ts"

export type { PostError } from "./ledger/Core.ts"
export type { StatementInput } from "./ledger/Import.ts"

// The double-entry journal of one workspace. Posted entries are immutable: a
// correction is a new entry with `reverses` pointing at the original.
export class Ledger extends Context.Service<Ledger, {
  readonly workspace: Workspace
  readonly createAccount: (input: NewAccount) => Effect.Effect<Account>
  readonly listAccounts: Effect.Effect<ReadonlyArray<Account>>
  readonly createCategory: (input: NewCategory) => Effect.Effect<Category, DuplicateCategory>
  readonly listCategories: Effect.Effect<ReadonlyArray<Category>>
  // Idempotent with `idempotencyKey`: the same key returns the first entry.
  readonly post: (entry: NewEntry) => Effect.Effect<JournalEntry, PostError>
  // A new entry with negated postings and `reverses` set. Idempotent:
  // reversing twice returns the same reversal entry.
  readonly reverse: (entryId: string) => Effect.Effect<JournalEntry, UnknownEntry | PostError>
  // A bank statement, read with `format` (detected when omitted), all or
  // nothing. Rows already imported on the account are skipped.
  readonly importCsv: (input: StatementInput) => Effect.Effect<ImportedStatement, PostError | CsvImportError>
  // What `importCsv` would do with the same input, without writing.
  readonly previewImport: (input: StatementInput) => Effect.Effect<ImportPreview, UnknownAccount | CsvImportError>
  readonly listEntries: Effect.Effect<ReadonlyArray<EntryStatus>>
  readonly reconcile: (entryId: string) => Effect.Effect<void, UnknownEntry>
  readonly unreconcile: (entryId: string) => Effect.Effect<void, UnknownEntry>
  readonly reconciliation: (accountId: string) => Effect.Effect<ReconciliationStatus, UnknownAccount | CobolError>
  readonly addRecurring: (
    input: NewRecurringPayment
  ) => Effect.Effect<RecurringPayment, UnknownAccount | UnknownCategory | InvalidRecurring>
  readonly listRecurring: Effect.Effect<ReadonlyArray<RecurringPayment>>
  // Stops a recurring payment; the entries it already posted stay.
  readonly removeRecurring: (paymentId: string) => Effect.Effect<void, UnknownRecurring>
  // Posts every due occurrence once, whatever the number of concurrent runs.
  readonly processRecurring: (now?: Date) => Effect.Effect<PostedEntries, PostError>
  readonly forecast: (until: Date) => Effect.Effect<ReadonlyArray<AccountForecast>, CobolError>
  readonly createLoan: (input: NewLoan) => Effect.Effect<Loan, InvalidLoan | PostError>
  readonly listLoans: Effect.Effect<ReadonlyArray<Loan>>
  // Posts every due installment once, whatever the number of concurrent runs.
  readonly processLoans: (now?: Date) => Effect.Effect<PostedEntries, PostError>
  readonly setBudget: (input: NewBudget) => Effect.Effect<Budget, UnknownCategory | InvalidBudget>
  readonly listBudgets: Effect.Effect<ReadonlyArray<Budget>>
  readonly removeBudget: (budgetId: string) => Effect.Effect<void, UnknownBudget>
  // Sets the category of a pattern; setting a pattern again replaces it.
  readonly setRule: (input: NewCategoryRule) => Effect.Effect<CategoryRule, UnknownCategory | InvalidRule>
  readonly listRules: Effect.Effect<ReadonlyArray<CategoryRule>>
  readonly removeRule: (ruleId: string) => Effect.Effect<void, UnknownRule>
  readonly budgetStatus: (month: string) => Effect.Effect<ReadonlyArray<BudgetStatus>, CobolError>
  readonly spendingByCategory: (month: string) => Effect.Effect<ReadonlyArray<CategoryTotal>, CobolError>
  readonly balances: Effect.Effect<ReadonlyArray<AccountBalance>, CobolError>
  readonly summary: Effect.Effect<LedgerSummary, CobolError>
  readonly trialBalance: Effect.Effect<TrialBalance, CobolError>
}>()("dupl3/Ledger") {
  // The ledger's rules, once, over any storage. In-memory and PostgreSQL
  // differ only by the repository they pass. Each domain lives in its own
  // module under `ledger/`, over the same core.
  static readonly make = (repository: LedgerRepository) =>
    Effect.gen(function*() {
      const core = makeCore(repository, yield* Cobol)
      return Ledger.of({
        workspace: repository.workspace,
        ...makeJournal(core),
        ...makeImport(core),
        ...makeSchedules(core),
        ...makePlanning(core),
        ...makeReporting(core)
      })
    })

  // One in-memory ledger (tests).
  static readonly makeMemory = (workspace: Workspace = { id: "memory", name: "In-memory workspace" }) =>
    Effect.flatMap(makeMemoryRepository(workspace), Ledger.make)

  static readonly layerMemory = Layer.effect(Ledger, Ledger.makeMemory()).pipe(Layer.provide(Cobol.layer))
}
