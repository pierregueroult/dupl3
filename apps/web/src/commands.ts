import { AccountType, Currency, ImportPreview, ImportedStatement, JournalEntry, StatementFormat } from "@dupl3/ledger"
import { Effect, Schema } from "effect"
import { Command, UiSchema } from "effect/ui"
import { HtmlFiles } from "effect/ui/html"
import { ApiFailure, makeApi } from "./api.ts"
import { counted } from "./plural.ts"

// Every write command of every page answers with one of these messages; each
// page shows the notice and bumps its refresh nonce on success.
export const MutationMessage = UiSchema.TaggedEnum({
  SucceededAction: { notice: Schema.String },
  FailedAction: { reason: Schema.String }
})

const reasonOf = (error: unknown): string => (error instanceof ApiFailure ? error.reason : "request failed")

const toMessage = <A, E>(effect: Effect.Effect<A, E>, notice: (value: A) => string) =>
  Effect.match(effect, {
    onSuccess: (value) => MutationMessage.SucceededAction({ notice: notice(value) }),
    onFailure: (error) => MutationMessage.FailedAction({ reason: reasonOf(error) })
  })

// Starts a browser download. The object URL is released after the click has
// been handled: revoking it synchronously cancels the download in some
// browsers.
const download = (filename: string, text: string, type: string) =>
  Effect.sync(() => {
    const url = URL.createObjectURL(new Blob([text], { type }))
    const a = document.createElement("a")
    a.href = url
    a.download = filename
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  })

export class DoCreateAccount extends Command.Service<DoCreateAccount>()("app/DoCreateAccount", {
  args: { name: Schema.String, type: AccountType, currency: Currency },
  success: MutationMessage
}) {
  static readonly layer = this.toLayer(Effect.map(makeApi, (api) =>
    (args: { name: string; type: AccountType; currency: Currency }) =>
      toMessage(api.post("/accounts", Schema.Unknown, args), () => `Account "${args.name}" created.`)))
}

const PostingInput = Schema.Struct({ accountId: Schema.String, amount: Schema.String })

// Posting an entry answers its own message: only then is the entry form
// cleared, not after any other action of the page.
export const EntryMessage = UiSchema.TaggedEnum({
  PostedEntry: { notice: Schema.String },
  FailedAction: { reason: Schema.String }
})

export class DoPostEntry extends Command.Service<DoPostEntry>()("app/DoPostEntry", {
  args: {
    date: Schema.String,
    description: Schema.String,
    categoryId: Schema.optional(Schema.String),
    postings: Schema.Array(PostingInput),
    idempotencyKey: Schema.String
  },
  success: EntryMessage
}) {
  static readonly layer = this.toLayer(Effect.map(makeApi, (api) =>
    (args: {
      date: string
      description: string
      categoryId?: string | undefined
      postings: ReadonlyArray<{ accountId: string; amount: string }>
      idempotencyKey: string
    }) =>
      Effect.match(api.post("/entries", JournalEntry, args), {
        onSuccess: () => EntryMessage.PostedEntry({ notice: `Entry "${args.description}" recorded.` }),
        onFailure: (error) => EntryMessage.FailedAction({ reason: reasonOf(error) })
      })))
}

// The statement import runs in steps: read the file, preview it (with the
// detected or a chosen format), then import it.
export const ImportMessage = UiSchema.TaggedEnum({
  ReadStatement: { name: Schema.String, text: Schema.String },
  // Each preview carries the run it answers, so the page drops stale ones.
  LoadedPreview: { preview: ImportPreview, run: Schema.Number },
  FailedPreview: { reason: Schema.String, run: Schema.Number },
  FailedImport: { reason: Schema.String },
  Imported: { notice: Schema.String }
})

const importFailure = (error: unknown) => ImportMessage.FailedImport({ reason: reasonOf(error) })

export class DoReadStatement extends Command.Service<DoReadStatement>()("app/DoReadStatement", {
  args: { file: Schema.instanceOf(File) },
  success: ImportMessage,
  mode: "switch"
}) {
  static readonly layer = this.toLayer(Effect.succeed(({ file }: { file: File }) =>
    Effect.match(HtmlFiles.readAsText(file), {
      onSuccess: (text) => ImportMessage.ReadStatement({ name: file.name, text }),
      onFailure: () => ImportMessage.FailedImport({ reason: `${file.name} could not be read.` })
    })))
}

const StatementArgs = {
  accountId: Schema.String,
  csv: Schema.String,
  format: Schema.optional(StatementFormat)
}

interface StatementArgs {
  readonly accountId: string
  readonly csv: string
  readonly format?: StatementFormat | undefined
}

interface PreviewArgs extends StatementArgs {
  readonly run: number
}

// A new preview cuts the one still running.
export class DoPreviewImport extends Command.Service<DoPreviewImport>()("app/DoPreviewImport", {
  args: { ...StatementArgs, run: Schema.Number },
  success: ImportMessage,
  mode: "switch"
}) {
  static readonly layer = this.toLayer(Effect.map(makeApi, (api) => ({ run, ...statement }: PreviewArgs) =>
    Effect.match(api.post("/import/preview", ImportPreview, statement), {
      onSuccess: (preview) => ImportMessage.LoadedPreview({ preview, run }),
      onFailure: (error) => ImportMessage.FailedPreview({ reason: reasonOf(error), run })
    })))
}

export class DoImportStatement extends Command.Service<DoImportStatement>()("app/DoImportStatement", {
  args: StatementArgs,
  success: ImportMessage
}) {
  static readonly layer = this.toLayer(Effect.map(makeApi, (api) => (args: StatementArgs) =>
    Effect.match(api.post("/import", ImportedStatement, args), {
      onSuccess: (result) =>
        ImportMessage.Imported({
          notice: result.skipped === 0
            ? `Imported ${counted(result.count, "transaction")}.`
            : `Imported ${counted(result.count, "transaction")}; ${result.skipped} already imported skipped.`
        }),
      onFailure: importFailure
    })))
}

export class DoReverse extends Command.Service<DoReverse>()("app/DoReverse", {
  args: { entryId: Schema.String },
  success: MutationMessage
}) {
  static readonly layer = this.toLayer(Effect.map(makeApi, (api) =>
    ({ entryId }: { entryId: string }) =>
      toMessage(api.post(`/entries/${encodeURIComponent(entryId)}/reverse`, JournalEntry), () => "Entry reversed.")))
}

export class DoExportCsv extends Command.Service<DoExportCsv>()("app/DoExportCsv", {
  args: {},
  success: MutationMessage
}) {
  static readonly layer = this.toLayer(Effect.map(makeApi, (api) => () =>
    toMessage(
      Effect.flatMap(api.getText("/export/entries.csv"), (text) => download("entries.csv", text, "text/csv")),
      () => "Exported entries.csv."
    )))
}

export class DoExportJson extends Command.Service<DoExportJson>()("app/DoExportJson", {
  args: {},
  success: MutationMessage
}) {
  static readonly layer = this.toLayer(Effect.map(makeApi, (api) => () =>
    toMessage(
      Effect.flatMap(api.getText("/export/all.json"), (text) => download("dupl3-export.json", text, "application/json")),
      () => "Exported dupl3-export.json (full workspace)."
    )))
}

export class DoCreateCategory extends Command.Service<DoCreateCategory>()("app/DoCreateCategory", {
  args: { name: Schema.String, accountType: Schema.Literals(["Expense", "Income"]) },
  success: MutationMessage
}) {
  static readonly layer = this.toLayer(Effect.map(makeApi, (api) =>
    (args: { name: string; accountType: "Expense" | "Income" }) =>
      toMessage(
        api.post("/categories", Schema.Unknown, { ...args, currency: "EUR" }),
        () => `Category "${args.name}" created.`
      )))
}

export class DoSetBudget extends Command.Service<DoSetBudget>()("app/DoSetBudget", {
  args: { categoryId: Schema.String, amount: Schema.String },
  success: MutationMessage
}) {
  static readonly layer = this.toLayer(Effect.map(makeApi, (api) =>
    (args: { categoryId: string; amount: string }) =>
      toMessage(api.post("/budgets", Schema.Unknown, args), () => "Budget saved.")))
}

export class DoRemoveBudget extends Command.Service<DoRemoveBudget>()("app/DoRemoveBudget", {
  args: { budgetId: Schema.String },
  success: MutationMessage
}) {
  static readonly layer = this.toLayer(Effect.map(makeApi, (api) =>
    ({ budgetId }: { budgetId: string }) =>
      toMessage(api.delete(`/budgets/${encodeURIComponent(budgetId)}`), () => "Budget removed.")))
}

export class DoSetRule extends Command.Service<DoSetRule>()("app/DoSetRule", {
  args: { pattern: Schema.String, categoryId: Schema.String },
  success: MutationMessage
}) {
  static readonly layer = this.toLayer(Effect.map(makeApi, (api) =>
    (args: { pattern: string; categoryId: string }) =>
      toMessage(api.post("/rules", Schema.Unknown, args), () => "Rule saved.")))
}

export class DoRemoveRule extends Command.Service<DoRemoveRule>()("app/DoRemoveRule", {
  args: { ruleId: Schema.String },
  success: MutationMessage
}) {
  static readonly layer = this.toLayer(Effect.map(makeApi, (api) =>
    ({ ruleId }: { ruleId: string }) =>
      toMessage(api.delete(`/rules/${encodeURIComponent(ruleId)}`), () => "Rule removed.")))
}

export class DoAddRecurring extends Command.Service<DoAddRecurring>()("app/DoAddRecurring", {
  args: {
    description: Schema.String,
    amount: Schema.String,
    accountId: Schema.String,
    categoryId: Schema.String,
    dayOfMonth: Schema.Number
  },
  success: MutationMessage
}) {
  static readonly layer = this.toLayer(Effect.map(makeApi, (api) =>
    (args: { description: string; amount: string; accountId: string; categoryId: string; dayOfMonth: number }) =>
      toMessage(api.post("/recurring", Schema.Unknown, args), () => `Recurring payment "${args.description}" added.`)))
}

export class DoStopRecurring extends Command.Service<DoStopRecurring>()("app/DoStopRecurring", {
  args: { recurringId: Schema.String },
  success: MutationMessage
}) {
  static readonly layer = this.toLayer(Effect.map(makeApi, (api) =>
    ({ recurringId }: { recurringId: string }) =>
      toMessage(
        api.delete(`/recurring/${encodeURIComponent(recurringId)}`),
        () => "Recurring payment stopped. The payments already made stay in the journal."
      )))
}

export class DoCreateLoan extends Command.Service<DoCreateLoan>()("app/DoCreateLoan", {
  args: {
    name: Schema.String,
    principal: Schema.String,
    annualRate: Schema.String,
    months: Schema.Number,
    accountId: Schema.String
  },
  success: MutationMessage
}) {
  static readonly layer = this.toLayer(Effect.map(makeApi, (api) =>
    (args: { name: string; principal: string; annualRate: string; months: number; accountId: string }) =>
      toMessage(api.post("/loans", Schema.Unknown, args), () => `Loan "${args.name}" added.`)))
}

export class DoSetReconciled extends Command.Service<DoSetReconciled>()("app/DoSetReconciled", {
  args: { entryId: Schema.String, reconciled: Schema.Boolean },
  success: MutationMessage
}) {
  static readonly layer = this.toLayer(Effect.map(makeApi, (api) =>
    ({ entryId, reconciled }: { entryId: string; reconciled: boolean }) => {
      const path = `/entries/${encodeURIComponent(entryId)}/reconcile`
      return toMessage(
        reconciled ? api.postEmpty(path) : api.delete(path),
        () => (reconciled ? "Marked as reconciled." : "Marked as not reconciled.")
      )
    }))
}
