import {
  type Amount,
  ImportPreview,
  type StatementFormat as Format,
  StatementFormat,
  isLoanEntryKey,
  isNegative,
  isPositive,
  ruleMatcher
} from "@dupl3/ledger"
import { Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Component, UiSchema, type View } from "effect/ui"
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
import { buildPostings } from "../entryForm.ts"
import { formatMoney, total } from "../money.ts"
import { counted } from "../plural.ts"
import { LoadCategories, LoadEntries, LoadLoans, LoadOverview, LoadRules } from "../queries.ts"
import { ui } from "../ui.ts"

const TransactionsMessage = UiSchema.TaggedEnum({
  UpdatedEntryDate: { value: Schema.String },
  UpdatedEntryDescription: { value: Schema.String },
  UpdatedEntryAmount: { value: Schema.String },
  UpdatedEntryKind: { value: Schema.Literals(["expense", "income", "transfer"]) },
  UpdatedEntryAccount: { value: Schema.String },
  UpdatedEntryOtherAccount: { value: Schema.String },
  UpdatedEntryCategory: { value: Schema.String },
  SubmittedEntry: {},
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
  PostedEntry: { notice: Schema.String },
  ExportedCsv: {},
  ExportedJson: {},
  SucceededAction: { notice: Schema.String },
  FailedAction: { reason: Schema.String }
})

// The view is rebuilt on every keystroke in the form: the journal shows the
// latest entries only, so a large import keeps typing smooth.
const JOURNAL_ROWS = 100

const latest = <E extends { readonly date: Date }>(entries: ReadonlyArray<E>): ReadonlyArray<E> =>
  [...entries].sort((a, b) => b.date.getTime() - a.date.getTime()).slice(0, JOURNAL_ROWS)

const TransactionsModel = Schema.Struct({
  refresh: Schema.Number,
  notice: Schema.NullOr(Schema.String),
  entryDate: Schema.String,
  entryDescription: Schema.String,
  entryAmount: Schema.String,
  entryKind: Schema.Literals(["expense", "income", "transfer"]),
  entryAccountId: Schema.String,
  entryOtherAccountId: Schema.String,
  entryCategoryId: Schema.String,
  // Picked by hand: rules no longer change it. Otherwise `entryRule` is the
  // pattern of the rule that chose the category, if any.
  entryCategoryChosen: Schema.Boolean,
  entryRule: Schema.NullOr(Schema.String),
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

const clearedImport = { importFileName: "", importCsv: "", importPreview: null, importFormat: null, importError: null } as const

const TransactionsDef = Html.component({
  name: "Transactions",
  model: TransactionsModel,
  message: TransactionsMessage,
  queries: {
    entries: {
      query: LoadEntries,
      args: ({ model }) => ({ refresh: model.refresh })
    },
    overview: {
      query: LoadOverview,
      args: ({ model }) => ({ refresh: model.refresh })
    },
    categories: {
      query: LoadCategories,
      args: ({ model }) => ({ refresh: model.refresh })
    },
    rules: {
      query: LoadRules,
      args: ({ model }) => ({ refresh: model.refresh })
    },
    loans: {
      query: LoadLoans,
      args: ({ model }) => ({ refresh: model.refresh })
    }
  }
}).make({
  init: () => ({
    refresh: 0,
    notice: null,
    entryDate: new Date().toISOString().slice(0, 10),
    entryDescription: "",
    entryAmount: "",
    entryKind: "expense" as const,
    entryAccountId: "",
    entryOtherAccountId: "",
    entryCategoryId: "",
    entryCategoryChosen: false,
    entryRule: null,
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
    UpdatedEntryDescription: ($, { value }) => {
      const next = $.evolve({ entryDescription: value })
      if ($.model.entryCategoryChosen || $.model.entryKind === "transfer") return next
      const rules = AsyncResult.isSuccess($.queries.rules) ? $.queries.rules.value : []
      const categories = AsyncResult.isSuccess($.queries.categories) ? $.queries.categories.value : []
      const accounts = AsyncResult.isSuccess($.queries.overview) ? $.queries.overview.value.accounts : []
      const rule = ruleMatcher(rules)(value)
      const category = rule === undefined ? undefined : categories.find((c) => c.id === rule.categoryId)
      if (rule === undefined || category === undefined) {
        // A category a rule chose goes when the description stops matching.
        return $.model.entryRule === null ? next : next.evolve({ entryCategoryId: "", entryRule: null })
      }
      const income = accounts.find((a) => a.id === category.accountId)?.type === "Income"
      return next.evolve({ entryCategoryId: category.id, entryKind: income ? "income" : "expense", entryRule: rule.pattern })
    },
    UpdatedEntryAmount: ($, { value }) => $.evolve({ entryAmount: value }),
    UpdatedEntryKind: ($, { value }) => $.evolve({ entryKind: value }),
    UpdatedEntryAccount: ($, { value }) => $.evolve({ entryAccountId: value }),
    UpdatedEntryOtherAccount: ($, { value }) => $.evolve({ entryOtherAccountId: value }),
    UpdatedEntryCategory: ($, { value }) =>
      $.evolve({ entryCategoryId: value, entryCategoryChosen: true, entryRule: null }),
    SubmittedEntry: ($) => {
      const m = $.model
      const categories = AsyncResult.isSuccess($.queries.categories) ? $.queries.categories.value : []
      const category = m.entryKind === "transfer" ? undefined : categories.find((c) => c.id === m.entryCategoryId)
      const built = buildPostings({
        kind: m.entryKind,
        amount: m.entryAmount,
        accountId: m.entryAccountId,
        otherAccountId: m.entryOtherAccountId,
        categoryAccountId: category?.accountId
      })
      if (built._tag === "Invalid") return $.evolve({ notice: `Error: ${built.reason}` })
      return $.run(DoPostEntry.make({
        date: m.entryDate,
        description: m.entryDescription.trim(),
        categoryId: category?.id,
        postings: built.postings,
        idempotencyKey: m.entryKey
      }))
    },
    ReversedEntry: ($, { entryId }) => $.run(DoReverse.make({ entryId })),
    SetReconciled: ($, { entryId, reconciled }) => $.run(DoSetReconciled.make({ entryId, reconciled })),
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
    ExportedCsv: ($) => $.run(DoExportCsv.make({})),
    ExportedJson: ($) => $.run(DoExportJson.make({})),
    PostedEntry: ($, { notice }) =>
      $.evolve({
        notice,
        refresh: $.model.refresh + 1,
        entryDescription: "",
        entryAmount: "",
        entryCategoryChosen: false,
        entryRule: null,
        entryKey: crypto.randomUUID()
      }),
    // An import that succeeded is done: its preview goes away.
    Imported: ($, { notice }) =>
      $.evolve({ ...clearedImport, notice, refresh: $.model.refresh + 1 }),
    SucceededAction: ($, { notice }) => $.evolve({ notice, refresh: $.model.refresh + 1 }),
    FailedAction: ($, { reason }) => $.evolve({ notice: `Error: ${reason}` })
  },
  view: (h, model) => {
    const accounts = AsyncResult.isSuccess(h.queries.overview) ? h.queries.overview.value.accounts : []
    const categories = AsyncResult.isSuccess(h.queries.categories) ? h.queries.categories.value : []
    // Money moves between bank accounts and debts; categories are picked apart.
    const moneyAccounts = accounts.filter((a) => a.type === "Asset" || a.type === "Liability")
    const accountNames = new Map(accounts.map((a) => [a.id, a.name]))
    // A loan's drawing and repayments follow its schedule: they are not reversed.
    const loans = AsyncResult.isSuccess(h.queries.loans) ? h.queries.loans.value : []
    const reversible = (entry: { readonly reverses?: string | undefined; readonly idempotencyKey?: string | undefined }) =>
      entry.reverses === undefined && !loans.some((loan) => isLoanEntryKey(loan.id, entry.idempotencyKey))
    // Money leaves the credited accounts for the debited ones.
    const movement = (postings: ReadonlyArray<{ readonly accountId: string; readonly amount: Amount }>) => {
      const names = (keep: (amount: Amount) => boolean) =>
        postings.filter((p) => keep(p.amount)).map((p) => accountNames.get(p.accountId) ?? "Unknown account").join(", ")
      return `${names(isNegative)} → ${names(isPositive)}`
    }
    const field = (label: string, ...controls: ReadonlyArray<View.Input<typeof TransactionsMessage.Type, never>>) =>
      h.label.class(ui.label).children(label, ...controls)
    const accountOptions = (selected: string, onChange: (value: string) => typeof TransactionsMessage.Type) =>
      h.select
        .class(ui.field)
        .attr("required", "true")
        .value(selected)
        .on("change", ({ value }) => onChange(value))
        .children(
          h.option.attr("value", "").attr("disabled", "true").children("Choose an account"),
          ...moneyAccounts.map((a) => h.option.attr("value", a.id).children(a.name))
        )
    // ---- Statement preview: the format read, adjustable, and the rows ----
    const importPreview = (preview: ImportPreview) => {
      const format = model.importFormat ?? preview.format
      // The rows shown were read with another format until the preview answers.
      const current = model.importError === null && !h.isRunning(DoPreviewImport)
      const change = (patch: Partial<Format>) => TransactionsMessage.ChangedImportFormat({ format: { ...format, ...patch } })
      const columnOptions = preview.columns.map((name, i) => ({ value: String(i), label: name }))
      const formatSelect = (
        label: string,
        value: string,
        options: ReadonlyArray<{ readonly value: string; readonly label: string }>,
        onChange: (value: string) => typeof TransactionsMessage.Type
      ) =>
        field(
          label,
          h.select.class(ui.field).value(value).on("change", ({ value }) => onChange(value)).children(
            ...options.map((o) => h.option.attr("value", o.value).children(o.label))
          )
        )
      const optionalColumn = (value: number | undefined) => (value === undefined ? "" : String(value))
      const toColumn = (value: string) => (value === "" ? undefined : Number(value))
      const fresh = preview.total - preview.alreadyImported
      return h.section.class(ui.panel).children(
        h.header.class("flex flex-col gap-1 sm:flex-row sm:items-baseline sm:justify-between").children(
          h.div.class("flex flex-col gap-0.5").children(
            h.h2.class(ui.panelTitle).children(`Import ${model.importFileName}`),
            h.p.class(ui.panelNote).children(
              `${preview.total} rows read`,
              preview.alreadyImported > 0 && `, ${preview.alreadyImported} already imported`,
              ". Check the columns below, then import."
            )
          ),
          h.div.class("flex gap-2").children(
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
          formatSelect("Date column", String(format.dateColumn), columnOptions, (v) => change({ dateColumn: Number(v) })),
          formatSelect("Description column", String(format.descriptionColumn), columnOptions, (v) => change({ descriptionColumn: Number(v) })),
          formatSelect(
            format.creditColumn === undefined ? "Amount column" : "Money out column",
            String(format.amountColumn),
            columnOptions,
            (v) => change({ amountColumn: Number(v) })
          ),
          formatSelect(
            "Money in column",
            optionalColumn(format.creditColumn),
            [{ value: "", label: "None: one signed amount" }, ...columnOptions],
            (v) => change({ creditColumn: toColumn(v) })
          ),
          formatSelect(
            "Category column",
            optionalColumn(format.categoryColumn),
            [{ value: "", label: "None" }, ...columnOptions],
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
        model.importError === null && h.div.class("-mx-5 overflow-x-auto").children(
          h.table.class(ui.table).children(
            h.thead(h.tr(
              h.th.class(ui.headCell, "pl-5").attr("scope", "col").children("Date"),
              h.th.class(ui.headCell).attr("scope", "col").children("Description"),
              h.th.class(ui.headCell).attr("scope", "col").children("Category"),
              h.th.class(ui.headNum).attr("scope", "col").children("Amount"),
              h.th.class(ui.headCell, "pr-5").attr("scope", "col").children("Status")
            )),
            h.tbody(preview.rows.map((row) =>
              h.tr.key(String(row.line)).class(row.alreadyImported && "text-subtle").children(
                h.td.class(ui.cell, "whitespace-nowrap pl-5 tabular-nums", row.alreadyImported ? "text-subtle" : "text-muted").children(
                  row.date.toISOString().slice(0, 10)
                ),
                h.td.class(ui.cell, row.alreadyImported && "text-subtle").children(row.description),
                h.td.class(ui.cell, "text-muted").children(row.category),
                h.td.class(ui.numCell, "whitespace-nowrap", row.alreadyImported ? "text-subtle" : isNegative(row.amount) ? "text-ink" : "text-gain").children(
                  `${formatMoney(row.amount)} €`
                ),
                h.td.class(ui.cell, "pr-5 text-xs", row.alreadyImported ? "text-subtle" : "text-gain").children(
                  row.alreadyImported ? "Already imported" : "New"
                )
              )
            ))
          )
        ),
        model.importError === null && preview.total > preview.rows.length &&
          h.p.class(ui.panelNote).children(`First ${preview.rows.length} of ${preview.total} rows shown.`)
      )
    }

    return h.div.class(ui.page).children(
      h.header.class("flex flex-col gap-1").children(
        h.h1.class(ui.pageTitle).children("Transactions"),
        h.p.class(ui.pageLead).children("Every posted entry. Entries are never edited: a mistake is corrected by reversing it.")
      ),
      model.notice !== null &&
        h.p
          .class(model.notice.startsWith("Error") ? ui.errorNotice : ui.notice)
          .attr("role", "status")
          .attr("aria-live", "polite")
          .children(model.notice),
      h.div.class("grid grid-cols-1 items-start gap-4 lg:grid-cols-3").children(
        h.section.class(ui.panel, "lg:col-span-2").children(
          h.h2.class(ui.panelTitle).children("Record a transaction"),
          h.form.class("grid grid-cols-1 gap-4 sm:grid-cols-2").on("submit", TransactionsMessage.SubmittedEntry()).children(
            field(
              "Type",
              h.select
                .class(ui.field)
                .value(model.entryKind)
                .on("change", ({ value }) =>
                  TransactionsMessage.UpdatedEntryKind({ value: value as "expense" | "income" | "transfer" }))
                .children(
                  h.option.attr("value", "expense").children("Expense"),
                  h.option.attr("value", "income").children("Income"),
                  h.option.attr("value", "transfer").children("Transfer between accounts")
                )
            ),
            field(
              "Date",
              h.input
                .class(ui.field)
                .attr("type", "date")
                .attr("required", "true")
                .value(model.entryDate)
                .on("input", ({ value }) => TransactionsMessage.UpdatedEntryDate({ value }))
            ),
            h.div.class("sm:col-span-2").children(field(
              "Description",
              h.input
                .class(ui.field)
                .attr("placeholder", "Groceries")
                .attr("required", "true")
                .value(model.entryDescription)
                .on("input", ({ value }) => TransactionsMessage.UpdatedEntryDescription({ value }))
            )),
            field(
              "Amount (€)",
              h.input
                .class(ui.field, "tabular-nums")
                .attr("placeholder", "12.50")
                .attr("required", "true")
                .attr("inputmode", "decimal")
                .value(model.entryAmount)
                .on("input", ({ value }) => TransactionsMessage.UpdatedEntryAmount({ value }))
            ),
            field(
              model.entryKind === "transfer" ? "From account" : model.entryKind === "income" ? "Paid into" : "Paid from",
              accountOptions(model.entryAccountId, (value) => TransactionsMessage.UpdatedEntryAccount({ value }))
            ),
            model.entryKind === "transfer"
              ? field("To account", accountOptions(model.entryOtherAccountId, (value) => TransactionsMessage.UpdatedEntryOtherAccount({ value })))
              : field(
                "Category",
                h.select
                  .class(ui.field)
                  .attr("required", "true")
                  .value(model.entryCategoryId)
                  .on("change", ({ value }) => TransactionsMessage.UpdatedEntryCategory({ value }))
                  .children(
                    h.option.attr("value", "").attr("disabled", "true").children("Choose a category"),
                    ...categories.map((c) => h.option.attr("value", c.id).children(c.name))
                  ),
                model.entryRule !== null &&
                  h.span.class("text-xs font-normal text-subtle").children(`Chosen by the rule "${model.entryRule}"`)
              ),
            h.div.class("flex items-end sm:col-span-2").children(
              h.button.class(ui.primaryButton).disabled(h.isRunning(DoPostEntry)).children("Record transaction")
            )
          )
        ),
        h.section.class(ui.panel).children(
          h.header.class("flex flex-col gap-0.5").children(
            h.h2.class(ui.panelTitle).children("Import a bank statement"),
            h.p.class(ui.panelNote).children("A CSV export from your bank. Rows imported before are recognized and skipped.")
          ),
          h.form.class("flex flex-col gap-4").children(
            field("Into account", accountOptions(model.importAccountId, (value) => TransactionsMessage.UpdatedImportAccount({ value }))),
            field(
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
              h.p.class(ui.errorNotice).attr("role", "alert").children(model.importError)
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
            )
          )
        )
      ),
      model.importPreview !== null && importPreview(model.importPreview),
      h.section.class(ui.panel).children(
        h.h2.class(ui.panelTitle).children("Journal"),
        AsyncResult.match(h.queries.entries, {
          onInitial: () => h.p.class(ui.empty).children("Loading…"),
          onFailure: () =>
            h.p.class(ui.errorNotice).attr("role", "alert").children("Entries could not be loaded. Reload the page to try again."),
          onSuccess: ({ value }) =>
            value.length === 0
              ? h.p.class(ui.empty).children("No transactions yet. Record one above or import a statement.")
              : h.div.class("-mx-5 flex flex-col gap-3 overflow-x-auto").children(
                value.length > JOURNAL_ROWS &&
                  h.p.class(ui.panelNote, "px-5").children(
                    `The ${JOURNAL_ROWS} most recent of ${value.length} entries. Export the entries to see them all.`
                  ),
                h.table.class(ui.table).children(
                  h.thead(h.tr(
                    h.th.class(ui.headCell, "pl-5").attr("scope", "col").children("Date"),
                    h.th.class(ui.headCell).attr("scope", "col").children("Description"),
                    h.th.class(ui.headCell).attr("scope", "col").children("Accounts"),
                    h.th.class(ui.headNum).attr("scope", "col").children("Amount"),
                    h.th.class(ui.headCell, "pr-5").attr("scope", "col").children(h.span.class("sr-only").children("Actions"))
                  )),
                  h.tbody(latest(value).map((entry) =>
                    h.tr.key(entry.id).children(
                      h.td.class(ui.cell, "whitespace-nowrap pl-5 text-muted tabular-nums").children(
                        entry.date.toISOString().slice(0, 10)
                      ),
                      h.td.class(ui.cell).children(
                        h.span.class("flex items-center gap-2").children(
                          entry.description,
                          entry.reconciled &&
                            h.span.class("rounded-full bg-gain-soft px-2 py-0.5 text-xs text-gain").children("Reconciled"),
                          entry.reverses !== undefined &&
                            h.span.class("rounded-full bg-sunken px-2 py-0.5 text-xs text-muted").children("Reversal")
                        )
                      ),
                      h.td.class(ui.cell, "text-muted").children(
                        movement(entry.postings)
                      ),
                      h.td.class(ui.numCell, "whitespace-nowrap text-ink").children(
                        `${formatMoney(total(entry.postings.filter((p) => isPositive(p.amount)).map((p) => p.amount)))} €`
                      ),
                      h.td.class(ui.cell, "whitespace-nowrap pr-5 text-right").children(
                        h.span.class("inline-flex gap-4").children(
                          h.button
                            .class(ui.linkButton)
                            .attr("type", "button")
                            .attr("title", entry.reconciled ? "Matched with your bank statement" : "Mark as matched with your bank statement")
                            .disabled(h.isRunning(DoSetReconciled))
                            .on("click", TransactionsMessage.SetReconciled({ entryId: entry.id, reconciled: !entry.reconciled }))
                            .children(entry.reconciled ? "Unreconcile" : "Reconcile"),
                          reversible(entry) &&
                            h.button
                              .class(ui.linkButton)
                              .attr("type", "button")
                              .disabled(h.isRunning(DoReverse))
                              .on("click", TransactionsMessage.ReversedEntry({ entryId: entry.id }))
                              .children("Reverse")
                        )
                      )
                    )
                  ))
                )
              )
        })
      )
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
