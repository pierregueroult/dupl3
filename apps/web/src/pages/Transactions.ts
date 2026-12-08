import { type Amount, isNegative, isPositive } from "@dupl3/ledger"
import { Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Component, UiSchema, type View } from "effect/ui"
import { Html } from "effect/ui/html"
import { DoExportCsv, DoExportJson, DoImportCsv, DoPostEntry, DoReverse, DoSetReconciled } from "../commands.ts"
import { buildPostings } from "../entryForm.ts"
import { formatMoney, total } from "../money.ts"
import { LoadCategories, LoadEntries, LoadOverview } from "../queries.ts"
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
  // One key per filled-in form: submitting it twice posts one entry.
  entryKey: Schema.String,
  importAccountId: Schema.String
})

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
    entryKey: crypto.randomUUID(),
    importAccountId: ""
  }),
  update: {
    UpdatedEntryDate: ($, { value }) => $.evolve({ entryDate: value }),
    UpdatedEntryDescription: ($, { value }) => $.evolve({ entryDescription: value }),
    UpdatedEntryAmount: ($, { value }) => $.evolve({ entryAmount: value }),
    UpdatedEntryKind: ($, { value }) => $.evolve({ entryKind: value }),
    UpdatedEntryAccount: ($, { value }) => $.evolve({ entryAccountId: value }),
    UpdatedEntryOtherAccount: ($, { value }) => $.evolve({ entryOtherAccountId: value }),
    UpdatedEntryCategory: ($, { value }) => $.evolve({ entryCategoryId: value }),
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
    ChoseCsvFile: ($, { file }) => $.run(DoImportCsv.make({ accountId: $.model.importAccountId, file })),
    UpdatedImportAccount: ($, { value }) => $.evolve({ importAccountId: value }),
    ExportedCsv: ($) => $.run(DoExportCsv.make({})),
    ExportedJson: ($) => $.run(DoExportJson.make({})),
    SucceededAction: ($, { notice }) =>
      $.evolve({
        notice,
        refresh: $.model.refresh + 1,
        entryDescription: "",
        entryAmount: "",
        entryKey: crypto.randomUUID()
      }),
    FailedAction: ($, { reason }) => $.evolve({ notice: `Error: ${reason}` })
  },
  view: (h, model) => {
    const accounts = AsyncResult.isSuccess(h.queries.overview) ? h.queries.overview.value.accounts : []
    const categories = AsyncResult.isSuccess(h.queries.categories) ? h.queries.categories.value : []
    // Money moves between bank accounts and debts; categories are picked apart.
    const moneyAccounts = accounts.filter((a) => a.type === "Asset" || a.type === "Liability")
    const accountNames = new Map(accounts.map((a) => [a.id, a.name]))
    // Money leaves the credited accounts for the debited ones.
    const movement = (postings: ReadonlyArray<{ readonly accountId: string; readonly amount: Amount }>) => {
      const names = (keep: (amount: Amount) => boolean) =>
        postings.filter((p) => keep(p.amount)).map((p) => accountNames.get(p.accountId) ?? "Unknown account").join(", ")
      return `${names(isNegative)} → ${names(isPositive)}`
    }
    const field = (label: string, control: View.Input<typeof TransactionsMessage.Type, never>) =>
      h.label.class(ui.label).children(label, control)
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
                  )
              ),
            h.div.class("flex items-end sm:col-span-2").children(
              h.button.class(ui.primaryButton).disabled(h.isRunning(DoPostEntry)).children("Record transaction")
            )
          )
        ),
        h.section.class(ui.panel).children(
          h.header.class("flex flex-col gap-0.5").children(
            h.h2.class(ui.panelTitle).children("Import a bank statement"),
            h.p.class(ui.panelNote).children("CSV with the columns date, description, amount and an optional category.")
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
                .attr("accept", ".csv,text/csv")
                .value("")
                .on("change", ({ files }) =>
                  files.length > 0 && files[0] !== undefined ? TransactionsMessage.ChoseCsvFile({ file: files[0] }) : undefined)
            )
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
                          entry.reverses === undefined &&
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
  DoPostEntry.layer,
  DoReverse.layer,
  DoSetReconciled.layer,
  DoImportCsv.layer,
  DoExportCsv.layer,
  DoExportJson.layer
])
