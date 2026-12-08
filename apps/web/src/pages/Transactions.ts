import {
  type Account,
  type Amount,
  type CategoryRule,
  ImportPreview,
  type StatementFormat as Format,
  StatementFormat,
  isLoanEntryKey,
  isNegative,
  isPositive
} from "@dupl3/ledger"
import { Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Command, Component, UiSchema, type View } from "effect/ui"
import { Html } from "effect/ui/html"
import {
  DoExportCsv,
  DoExportJson,
  DoImportStatement,
  DoPostEntry,
  DoPreviewImport,
  DoReadStatement,
  DoReverse,
  DoSetReconciled
} from "../commands.ts"
import { buildPostings, suggestCategory } from "../entryForm.ts"
import { Feedback, answerIn, failure, success } from "../feedback.ts"
import { total } from "../money.ts"
import { counted } from "../plural.ts"
import { LoadCategories, LoadEntries, LoadLoans, LoadOverview, LoadRules } from "../queries.ts"
import { ui } from "../ui.ts"
import { type Choice, asChoices, viewKit } from "../view.ts"

const EntryKind = Schema.Literals(["expense", "income", "transfer"])

const TransactionsMessage = UiSchema.TaggedEnum({
  UpdatedEntryDate: { value: Schema.String },
  UpdatedEntryDescription: { value: Schema.String },
  UpdatedEntryAmount: { value: Schema.String },
  UpdatedEntryKind: { value: EntryKind },
  UpdatedEntryAccount: { value: Schema.String },
  UpdatedEntryOtherAccount: { value: Schema.String },
  UpdatedEntryCategory: { value: Schema.String },
  SubmittedEntry: {},
  PostedEntry: { notice: Schema.String },
  ReversedEntry: { entryId: Schema.String },
  SetReconciled: { entryId: Schema.String, reconciled: Schema.Boolean },
  ChoseCsvFile: { file: Schema.instanceOf(File) },
  UpdatedImportAccount: { value: Schema.String },
  ReadStatement: { name: Schema.String, text: Schema.String },
  LoadedPreview: { preview: ImportPreview, run: Schema.Number },
  FailedPreview: { reason: Schema.String, run: Schema.Number },
  ChangedImportFormat: { format: StatementFormat },
  ConfirmedImport: {},
  CancelledImport: {},
  FailedImport: { reason: Schema.String },
  Imported: { notice: Schema.String },
  ExportedCsv: {},
  ExportedJson: {},
  Answered: { feedback: Feedback }
})
type TransactionsMessage = typeof TransactionsMessage.Type

const Area = { entry: "entry", import: "import", journal: "journal", export: "export" } as const

// The view is rebuilt on every keystroke in the form: the journal shows the
// latest entries only, so a large import keeps typing smooth.
const JOURNAL_ROWS = 100

const latest = <E extends { readonly date: Date }>(entries: ReadonlyArray<E>): ReadonlyArray<E> =>
  [...entries].sort((a, b) => b.date.getTime() - a.date.getTime()).slice(0, JOURNAL_ROWS)

const TransactionsModel = Schema.Struct({
  refresh: Schema.Number,
  feedback: Schema.NullOr(Feedback),
  entryDate: Schema.String,
  entryDescription: Schema.String,
  entryAmount: Schema.String,
  entryKind: EntryKind,
  entryAccountId: Schema.String,
  entryOtherAccountId: Schema.String,
  entryCategoryId: Schema.String,
  // Picked by hand: rules no longer change the category nor the type.
  entryCategoryChosen: Schema.Boolean,
  // One key per filled-in form: submitting it twice posts one entry.
  entryKey: Schema.String,
  importAccountId: Schema.String,
  // The statement being imported: its text, and the preview of the import
  // with the format it was read with.
  importFileName: Schema.String,
  importCsv: Schema.String,
  importPreview: Schema.NullOr(ImportPreview),
  // The format last chosen, which the preview may not have accepted yet, and
  // why the statement could not be read with it.
  importFormat: Schema.NullOr(StatementFormat),
  importError: Schema.NullOr(Schema.String),
  // The last preview asked for: answers to earlier ones are dropped.
  importRun: Schema.Number
})
type TransactionsModel = typeof TransactionsModel.Type

const clearedImport = { importFileName: "", importCsv: "", importPreview: null, importFormat: null, importError: null } as const

type Category = { readonly id: string; readonly name: string; readonly accountId: string }

interface Loaded {
  readonly rules: ReadonlyArray<CategoryRule>
  readonly categories: ReadonlyArray<Category>
  readonly accounts: ReadonlyArray<Account>
}

const valueOr = <A, E>(result: AsyncResult.AsyncResult<A, E>, fallback: A): A =>
  AsyncResult.isSuccess(result) ? result.value : fallback

const loadedOf = <E>(queries: {
  readonly rules: AsyncResult.AsyncResult<ReadonlyArray<CategoryRule>, E>
  readonly categories: AsyncResult.AsyncResult<ReadonlyArray<Category>, E>
  readonly overview: AsyncResult.AsyncResult<{ readonly accounts: ReadonlyArray<Account> }, E>
}): Loaded => ({
  rules: valueOr(queries.rules, []),
  categories: valueOr(queries.categories, []),
  accounts: valueOr(queries.overview, { accounts: [] }).accounts
})

// The type and category the entry form stands for: what the user picked, or
// what a rule suggests for the description until they pick a category. It is
// derived, not stored, so rules that load after the first keystroke apply.
const effectiveEntry = (model: TransactionsModel, loaded: Loaded) => {
  const suggestion = model.entryCategoryChosen || model.entryKind === "transfer"
    ? undefined
    : suggestCategory(model.entryDescription, loaded.rules, loaded.categories, loaded.accounts)
  return {
    kind: suggestion?.kind ?? model.entryKind,
    categoryId: suggestion?.categoryId ?? model.entryCategoryId,
    rule: suggestion?.pattern
  }
}

const TransactionsDef = Html.component({
  name: "Transactions",
  model: TransactionsModel,
  message: TransactionsMessage,
  queries: {
    entries: { query: LoadEntries, args: ({ model }) => ({ refresh: model.refresh }) },
    overview: { query: LoadOverview, args: ({ model }) => ({ refresh: model.refresh }) },
    categories: { query: LoadCategories, args: ({ model }) => ({ refresh: model.refresh }) },
    rules: { query: LoadRules, args: ({ model }) => ({ refresh: model.refresh }) },
    loans: { query: LoadLoans, args: ({ model }) => ({ refresh: model.refresh }) }
  }
}).make({
  init: () => ({
    refresh: 0,
    feedback: null,
    entryDate: new Date().toISOString().slice(0, 10),
    entryDescription: "",
    entryAmount: "",
    entryKind: "expense" as const,
    entryAccountId: "",
    entryOtherAccountId: "",
    entryCategoryId: "",
    entryCategoryChosen: false,
    entryKey: crypto.randomUUID(),
    importAccountId: "",
    importFileName: "",
    importCsv: "",
    importPreview: null,
    importFormat: null,
    importError: null,
    importRun: 0
  }),
  update: {
    UpdatedEntryDate: ($, { value }) => $.evolve({ entryDate: value }),
    UpdatedEntryDescription: ($, { value }) => $.evolve({ entryDescription: value }),
    UpdatedEntryAmount: ($, { value }) => $.evolve({ entryAmount: value }),
    // Changing the type by hand keeps the suggested category, now as the
    // user's choice.
    UpdatedEntryKind: ($, { value }) => {
      const current = effectiveEntry($.model, loadedOf($.queries))
      return current.rule === undefined
        ? $.evolve({ entryKind: value })
        : $.evolve({ entryKind: value, entryCategoryId: current.categoryId, entryCategoryChosen: true })
    },
    UpdatedEntryAccount: ($, { value }) => $.evolve({ entryAccountId: value }),
    UpdatedEntryOtherAccount: ($, { value }) => $.evolve({ entryOtherAccountId: value }),
    UpdatedEntryCategory: ($, { value }) => $.evolve({ entryCategoryId: value, entryCategoryChosen: true }),
    SubmittedEntry: ($) => {
      const m = $.model
      const loaded = loadedOf($.queries)
      const entry = effectiveEntry(m, loaded)
      const category = entry.kind === "transfer" ? undefined : loaded.categories.find((c) => c.id === entry.categoryId)
      const built = buildPostings({
        kind: entry.kind,
        amount: m.entryAmount,
        accountId: m.entryAccountId,
        otherAccountId: m.entryOtherAccountId,
        categoryAccountId: category?.accountId
      })
      if (built._tag === "Invalid") return $.evolve({ feedback: failure(Area.entry, built.reason) })
      return $.run(
        DoPostEntry.make({
          date: m.entryDate,
          description: m.entryDescription.trim(),
          categoryId: category?.id,
          postings: built.postings,
          idempotencyKey: m.entryKey
        }).pipe(Command.map((answer) =>
          answer._tag === "SucceededAction"
            ? TransactionsMessage.PostedEntry({ notice: answer.notice })
            : TransactionsMessage.Answered({ feedback: failure(Area.entry, answer.reason) })
        ))
      )
    },
    // Only a recorded entry clears the form; the type and accounts stay for
    // the next one.
    PostedEntry: ($, { notice }) =>
      $.evolve({
        feedback: success(Area.entry, notice),
        refresh: $.model.refresh + 1,
        entryDescription: "",
        entryAmount: "",
        entryCategoryId: "",
        entryCategoryChosen: false,
        entryKey: crypto.randomUUID()
      }),
    ReversedEntry: ($, { entryId }) => $.run(DoReverse.make({ entryId }).pipe(answerIn(Area.journal))),
    SetReconciled: ($, { entryId, reconciled }) =>
      $.run(DoSetReconciled.make({ entryId, reconciled }).pipe(answerIn(Area.journal))),
    ChoseCsvFile: ($, { file }) =>
      $.evolve({ ...clearedImport, importRun: $.model.importRun + 1 }).run(DoReadStatement.make({ file })),
    ReadStatement: ($, { name, text }) => {
      const next = $.evolve({ importFileName: name, importCsv: text })
      return $.model.importAccountId === ""
        ? next
        : next.evolve({ importRun: $.model.importRun + 1 }).run(
          DoPreviewImport.make({ accountId: $.model.importAccountId, csv: text, run: $.model.importRun + 1 })
        )
    },
    UpdatedImportAccount: ($, { value }) => {
      const next = $.evolve({ importAccountId: value })
      return $.model.importCsv === ""
        ? next
        : next.evolve({ importRun: $.model.importRun + 1 }).run(DoPreviewImport.make({
          accountId: value,
          csv: $.model.importCsv,
          format: $.model.importFormat ?? undefined,
          run: $.model.importRun + 1
        }))
    },
    LoadedPreview: ($, { preview, run }) =>
      run === $.model.importRun ? $.evolve({ importPreview: preview, importFormat: preview.format, importError: null }) : $,
    FailedPreview: ($, { reason, run }) => (run === $.model.importRun ? $.evolve({ importError: reason }) : $),
    ChangedImportFormat: ($, { format }) =>
      $.evolve({ importFormat: format, importError: null, importRun: $.model.importRun + 1 }).run(
        DoPreviewImport.make({ accountId: $.model.importAccountId, csv: $.model.importCsv, format, run: $.model.importRun + 1 })
      ),
    ConfirmedImport: ($) =>
      $.run(DoImportStatement.make({
        accountId: $.model.importAccountId,
        csv: $.model.importCsv,
        format: $.model.importPreview?.format
      })),
    CancelledImport: ($) => $.evolve({ ...clearedImport, importRun: $.model.importRun + 1 }),
    FailedImport: ($, { reason }) => $.evolve({ importError: reason }),
    // An import that succeeded is done: its preview goes away.
    Imported: ($, { notice }) =>
      $.evolve({ ...clearedImport, feedback: success(Area.import, notice), refresh: $.model.refresh + 1 }),
    ExportedCsv: ($) => $.run(DoExportCsv.make({}).pipe(answerIn(Area.export))),
    ExportedJson: ($) => $.run(DoExportJson.make({}).pipe(answerIn(Area.export))),
    // An export changes nothing: the page does not refetch.
    Answered: ($, { feedback }) =>
      feedback.failed || feedback.area === Area.export
        ? $.evolve({ feedback })
        : $.evolve({ feedback, refresh: $.model.refresh + 1 })
  },
  view: (h, model) => {
    const kit = viewKit(h)
    type Child = View.Input<TransactionsMessage, never>
    const loaded = loadedOf(h.queries)
    const entry = effectiveEntry(model, loaded)
    // Money moves between bank accounts and debts; categories are picked apart.
    const moneyAccounts = asChoices(loaded.accounts.filter((a) => a.type === "Asset" || a.type === "Liability"))
    const accountNames = new Map(loaded.accounts.map((a) => [a.id, a.name]))
    // A loan's drawing and repayments follow its schedule: they are not reversed.
    const loans = valueOr(h.queries.loans, [])
    const reversible = (e: { readonly reverses?: string | undefined; readonly idempotencyKey?: string | undefined }) =>
      e.reverses === undefined && !loans.some((loan) => isLoanEntryKey(loan.id, e.idempotencyKey))
    // Money leaves the credited accounts for the debited ones.
    const movement = (postings: ReadonlyArray<{ readonly accountId: string; readonly amount: Amount }>) => {
      const names = (keep: (amount: Amount) => boolean) =>
        postings.filter((p) => keep(p.amount)).map((p) => accountNames.get(p.accountId) ?? "Unknown account").join(", ")
      return `${names(isNegative)} → ${names(isPositive)}`
    }
    const accountSelect = (value: string, onChange: (value: string) => TransactionsMessage) =>
      kit.select(value, onChange, moneyAccounts, "Choose an account")

    // ---- Statement preview: the format read, adjustable, and the rows ----
    const importPreview = (preview: ImportPreview): Child => {
      const format = model.importFormat ?? preview.format
      // The rows shown were read with another format until the preview answers.
      const current = model.importError === null && !h.isRunning(DoPreviewImport)
      const change = (patch: Partial<Format>) => TransactionsMessage.ChangedImportFormat({ format: { ...format, ...patch } })
      const columns: ReadonlyArray<Choice> = preview.columns.map((name, i) => ({ value: String(i), label: name }))
      const formatSelect = (
        label: string,
        value: string,
        choices: ReadonlyArray<Choice>,
        onChange: (value: string) => TransactionsMessage
      ) => kit.field(label, kit.select(value, onChange, choices))
      const optionalColumn = (value: number | undefined) => (value === undefined ? "" : String(value))
      const toColumn = (value: string) => (value === "" ? undefined : Number(value))
      const fresh = preview.total - preview.alreadyImported
      return h.section.class(ui.panel).children(
        h.div.class("flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between").children(
          kit.panelHeader(
            `Import ${model.importFileName}`,
            `${preview.total} rows read${
              preview.alreadyImported > 0 ? `, ${preview.alreadyImported} already imported` : ""
            }. Check the columns below, then import.`
          ),
          h.div.class("flex shrink-0 gap-2").children(
            h.button.class(ui.secondaryButton).attr("type", "button").on("click", TransactionsMessage.CancelledImport()).children("Cancel"),
            h.button
              .class(ui.primaryButton)
              .attr("type", "button")
              .disabled(!current || fresh === 0 || h.isRunning(DoImportStatement))
              .on("click", TransactionsMessage.ConfirmedImport())
              .children(fresh === 0 ? "Nothing new to import" : `Import ${counted(fresh, "transaction")}`)
          )
        ),
        h.div.class("grid grid-cols-2 gap-4 sm:grid-cols-4").children(
          formatSelect("Date column", String(format.dateColumn), columns, (v) => change({ dateColumn: Number(v) })),
          formatSelect("Description column", String(format.descriptionColumn), columns, (v) => change({ descriptionColumn: Number(v) })),
          formatSelect(
            format.creditColumn === undefined ? "Amount column" : "Money out column",
            String(format.amountColumn),
            columns,
            (v) => change({ amountColumn: Number(v) })
          ),
          formatSelect(
            "Money in column",
            optionalColumn(format.creditColumn),
            [{ value: "", label: "None: one signed amount" }, ...columns],
            (v) => change({ creditColumn: toColumn(v) })
          ),
          formatSelect(
            "Category column",
            optionalColumn(format.categoryColumn),
            [{ value: "", label: "None" }, ...columns],
            (v) => change({ categoryColumn: toColumn(v) })
          ),
          formatSelect(
            "Dates",
            format.dateFormat,
            [{ value: "DD/MM/YYYY", label: "31/12/2026" }, { value: "YYYY-MM-DD", label: "2026-12-31" }],
            (v) => change({ dateFormat: v === "YYYY-MM-DD" ? "YYYY-MM-DD" : "DD/MM/YYYY" })
          ),
          formatSelect(
            "Decimals",
            format.decimalSeparator,
            [{ value: ",", label: "1 234,56" }, { value: ".", label: "1,234.56" }],
            (v) => change({ decimalSeparator: v === "," ? "," : "." })
          ),
          formatSelect(
            "Separator",
            format.delimiter,
            [{ value: ";", label: "Semicolon" }, { value: ",", label: "Comma" }, { value: "\t", label: "Tab" }],
            (v) => change({ delimiter: v === ";" ? ";" : v === "\t" ? "\t" : "," })
          )
        ),
        model.importError !== null &&
          h.p.class(ui.errorNotice).attr("role", "alert").children(
            `This statement cannot be read with these settings: ${model.importError}`
          ),
        model.importError === null && kit.table(
          [{ label: "Date" }, { label: "Description" }, { label: "Category" }, { label: "Amount", numeric: true }, { label: "Status" }],
          preview.rows.map((row) =>
            h.tr.key(String(row.line)).children(
              h.td.class(ui.cell, "whitespace-nowrap pl-5 tabular-nums", row.alreadyImported ? "text-subtle" : "text-muted").children(
                row.date.toISOString().slice(0, 10)
              ),
              h.td.class(ui.cell, row.alreadyImported && "text-subtle").children(row.description),
              h.td.class(ui.cell, "text-muted").children(row.category),
              h.td.class(ui.numCell, row.alreadyImported ? "text-subtle" : isNegative(row.amount) ? "text-ink" : "text-gain").children(
                kit.money(row.amount)
              ),
              h.td.class(ui.cell, "pr-5 text-xs", row.alreadyImported ? "text-subtle" : "text-gain").children(
                row.alreadyImported ? "Already imported" : "New"
              )
            )
          )
        ),
        model.importError === null && preview.total > preview.rows.length &&
          h.p.class(ui.panelNote).children(`First ${preview.rows.length} of ${preview.total} rows shown.`)
      )
    }

    // ---- Entry form ---------------------------------------------------------
    const entryForm = kit.panel(
      "Record a transaction",
      undefined,
      "lg:col-span-2",
      h.form.class("grid grid-cols-1 gap-4 sm:grid-cols-2").on("submit", TransactionsMessage.SubmittedEntry()).children(
        kit.field(
          "Type",
          kit.select(
            entry.kind,
            (value) =>
              TransactionsMessage.UpdatedEntryKind({
                value: value === "income" ? "income" : value === "transfer" ? "transfer" : "expense"
              }),
            [
              { value: "expense", label: "Expense" },
              { value: "income", label: "Income" },
              { value: "transfer", label: "Transfer between accounts" }
            ]
          )
        ),
        kit.field(
          "Date",
          h.input
            .class(ui.field)
            .attr("type", "date")
            .attr("required", "true")
            .value(model.entryDate)
            .on("input", ({ value }) => TransactionsMessage.UpdatedEntryDate({ value }))
        ),
        h.div.class("sm:col-span-2").children(kit.field(
          "Description",
          kit.textInput(model.entryDescription, (value) => TransactionsMessage.UpdatedEntryDescription({ value }), {
            placeholder: "Groceries"
          })
        )),
        kit.field(
          "Amount (€)",
          kit.textInput(model.entryAmount, (value) => TransactionsMessage.UpdatedEntryAmount({ value }), {
            placeholder: "12.50",
            inputmode: "decimal",
            className: "tabular-nums"
          })
        ),
        kit.field(
          entry.kind === "transfer" ? "From account" : entry.kind === "income" ? "Paid into" : "Paid from",
          accountSelect(model.entryAccountId, (value) => TransactionsMessage.UpdatedEntryAccount({ value }))
        ),
        entry.kind === "transfer"
          ? kit.field(
            "To account",
            accountSelect(model.entryOtherAccountId, (value) => TransactionsMessage.UpdatedEntryOtherAccount({ value }))
          )
          : kit.field(
            "Category",
            kit.select(
              entry.categoryId,
              (value) => TransactionsMessage.UpdatedEntryCategory({ value }),
              asChoices(loaded.categories),
              "Choose a category"
            ),
            entry.rule !== undefined &&
              h.span.class("text-xs font-normal text-subtle").children(`Suggested by the rule "${entry.rule}"`)
          ),
        h.div.class("sm:col-span-2").children(
          kit.submitRow("Record transaction", h.isRunning(DoPostEntry), model.feedback, Area.entry)
        )
      )
    )

    // ---- Import and export --------------------------------------------------
    const importPanel = kit.panel(
      "Import a bank statement",
      "A CSV export from your bank. Rows imported before are recognized and skipped.",
      false,
      h.form.class("flex flex-col gap-4").children(
        kit.field("Into account", accountSelect(model.importAccountId, (value) => TransactionsMessage.UpdatedImportAccount({ value }))),
        kit.field(
          "File",
          h.input
            .class(
              "block w-full text-sm text-muted",
              "file:mr-3 file:h-9 file:rounded-md file:border file:border-line-strong file:bg-surface file:px-3 file:text-sm file:font-medium file:text-ink hover:file:bg-sunken"
            )
            .attr("type", "file")
            .attr("accept", ".csv,.txt,text/csv")
            .value("")
            .on("change", ({ files }) =>
              files.length > 0 && files[0] !== undefined ? TransactionsMessage.ChoseCsvFile({ file: files[0] }) : undefined)
        ),
        model.importCsv !== "" && model.importAccountId === "" &&
          h.p.class(ui.panelNote).children(`Choose the account ${model.importFileName} belongs to.`),
        model.importPreview === null && model.importError !== null &&
          h.p.class(ui.errorNotice).attr("role", "alert").children(model.importError),
        kit.feedback(model.feedback, Area.import)
      ),
      h.div.class("flex flex-col gap-2 border-t border-line pt-4").children(
        h.p.class(ui.panelNote).children("Export"),
        h.div.class("flex flex-wrap gap-2").children(
          h.button
            .class(ui.secondaryButton)
            .attr("type", "button")
            .disabled(h.isRunning(DoExportCsv))
            .on("click", TransactionsMessage.ExportedCsv())
            .children("Entries (CSV)"),
          h.button
            .class(ui.secondaryButton)
            .attr("type", "button")
            .disabled(h.isRunning(DoExportJson))
            .on("click", TransactionsMessage.ExportedJson())
            .children("Everything (JSON)")
        ),
        kit.feedback(model.feedback, Area.export)
      )
    )

    // ---- Journal ------------------------------------------------------------
    const journal = kit.panel(
      "Journal",
      undefined,
      false,
      kit.feedback(model.feedback, Area.journal),
      AsyncResult.match(h.queries.entries, {
        onInitial: kit.loading,
        onFailure: () => kit.loadFailed("Entries"),
        onSuccess: ({ value }) =>
          value.length === 0
            ? kit.empty("No transactions yet. Record one above or import a statement.")
            : h.div.class("flex flex-col gap-3").children(
              value.length > JOURNAL_ROWS &&
                h.p.class(ui.panelNote).children(
                  `The ${JOURNAL_ROWS} most recent of ${value.length} entries. Export the entries to see them all.`
                ),
              kit.table(
                [{ label: "Date" }, { label: "Description" }, { label: "Accounts" }, { label: "Amount", numeric: true }, { label: "" }],
                latest(value).map((e) =>
                  h.tr.key(e.id).children(
                    h.td.class(ui.cell, "whitespace-nowrap pl-5 text-muted tabular-nums").children(e.date.toISOString().slice(0, 10)),
                    h.td.class(ui.cell).children(
                      h.span.class("flex items-center gap-2").children(
                        e.description,
                        e.reconciled && h.span.class("rounded-full bg-gain-soft px-2 py-0.5 text-xs text-gain").children("Reconciled"),
                        e.reverses !== undefined &&
                          h.span.class("rounded-full bg-sunken px-2 py-0.5 text-xs text-muted").children("Reversal")
                      )
                    ),
                    h.td.class(ui.cell, "text-muted").children(movement(e.postings)),
                    h.td.class(ui.numCell, "text-ink").children(
                      kit.money(total(e.postings.filter((p) => isPositive(p.amount)).map((p) => p.amount)))
                    ),
                    h.td.class(ui.cell, "whitespace-nowrap pr-5 text-right").children(
                      h.span.class("inline-flex gap-4").children(
                        kit.linkButton(
                          e.reconciled ? "Unreconcile" : "Reconcile",
                          h.isRunning(DoSetReconciled),
                          TransactionsMessage.SetReconciled({ entryId: e.id, reconciled: !e.reconciled }),
                          e.reconciled ? "Matched with your bank statement" : "Mark as matched with your bank statement"
                        ),
                        reversible(e) &&
                          kit.linkButton("Reverse", h.isRunning(DoReverse), TransactionsMessage.ReversedEntry({ entryId: e.id }))
                      )
                    )
                  )
                )
              )
            )
      })
    )

    return h.div.class(ui.page).children(
      kit.pageHeader("Transactions", "Every posted entry. Entries are never edited: a mistake is corrected by reversing it."),
      h.div.class("grid grid-cols-1 items-start gap-4 lg:grid-cols-3").children(entryForm, importPanel),
      model.importPreview !== null && importPreview(model.importPreview),
      journal
    )
  }
})

export const TransactionsPage = Component.provide(TransactionsDef, [
  LoadEntries.layer,
  LoadOverview.layer,
  LoadCategories.layer,
  LoadRules.layer,
  LoadLoans.layer,
  DoPostEntry.layer,
  DoReverse.layer,
  DoSetReconciled.layer,
  DoReadStatement.layer,
  DoPreviewImport.layer,
  DoImportStatement.layer,
  DoExportCsv.layer,
  DoExportJson.layer
])
