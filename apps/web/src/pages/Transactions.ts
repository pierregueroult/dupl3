import { format as formatAmount } from "@dupl3/ledger"
import { Effect, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Component, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import {
  DoExportCsv,
  DoExportJson,
  DoImportCsv,
  DoPostEntry,
  DoReverse,
  LoadCategories,
  LoadEntries,
  LoadOverview,
  MutationMessage
} from "../queries.ts"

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
  ChoseCsvFile: { file: Schema.instanceOf(File) },
  UpdatedImportAccount: { value: Schema.String },
  ExportedCsv: {},
  ExportedJson: {},
  SucceededAction: { notice: Schema.String },
  FailedAction: { reason: Schema.String }
})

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
      const category = categories.find((c) => c.id === m.entryCategoryId)
      const counterpart = category !== undefined ? category.accountId : m.entryOtherAccountId
      // Ordinary operations never require the user to enter debits/credits:
      // the balanced double-entry postings are built here.
      const postings =
        m.entryKind === "transfer"
          ? [
              { accountId: m.entryOtherAccountId, amount: m.entryAmount },
              { accountId: m.entryAccountId, amount: `-${m.entryAmount}` }
            ]
          : m.entryKind === "income"
            ? [
                { accountId: m.entryAccountId, amount: m.entryAmount },
                { accountId: counterpart, amount: `-${m.entryAmount}` }
              ]
            : [
                { accountId: counterpart, amount: m.entryAmount },
                { accountId: m.entryAccountId, amount: `-${m.entryAmount}` }
              ]
      return $.run(DoPostEntry.make({
        date: m.entryDate,
        description: m.entryDescription,
        categoryId: m.entryCategoryId === "" ? undefined : m.entryCategoryId,
        postings
      }))
    },
    ReversedEntry: ($, { entryId }) => $.run(DoReverse.make({ entryId })),
    ChoseCsvFile: ($, { file }) => $.run(DoImportCsv.make({ accountId: $.model.importAccountId, file })),
    UpdatedImportAccount: ($, { value }) => $.evolve({ importAccountId: value }),
    ExportedCsv: ($) => $.run(DoExportCsv.make({})),
    ExportedJson: ($) => $.run(DoExportJson.make({})),
    SucceededAction: ($, { notice }) =>
      $.evolve({
        notice,
        refresh: $.model.refresh + 1,
        entryDescription: "",
        entryAmount: ""
      }),
    FailedAction: ($, { reason }) => $.evolve({ notice: `Error: ${reason}` })
  },
  view: (h, model) => {
    const accounts = AsyncResult.isSuccess(h.queries.overview) ? h.queries.overview.value.accounts : []
    const categories = AsyncResult.isSuccess(h.queries.categories) ? h.queries.categories.value : []
    const accountOptions = (selected: string, onChange: (value: string) => typeof TransactionsMessage.Type) =>
      h.select
        .attr("required", "true")
        .value(selected)
        .on("change", ({ value }) => onChange(value))
        .children(
          h.option.attr("value", "").attr("disabled", "true").children("— account —"),
          ...accounts.map((a) => h.option.attr("value", a.id).children(`${a.name} (${a.type})`))
        )
    return h.div(
      h.h1("Transactions"),
      model.notice !== null && h.p.attr("role", "status").children(model.notice),
      h.h2("Record an operation"),
      h.form.on("submit", TransactionsMessage.SubmittedEntry()).children(
        h.input
          .attr("type", "date")
          .attr("required", "true")
          .value(model.entryDate)
          .on("input", ({ value }) => TransactionsMessage.UpdatedEntryDate({ value })),
        h.input
          .attr("placeholder", "Description")
          .attr("required", "true")
          .value(model.entryDescription)
          .on("input", ({ value }) => TransactionsMessage.UpdatedEntryDescription({ value })),
        h.input
          .attr("placeholder", "Amount (EUR)")
          .attr("required", "true")
          .attr("inputmode", "decimal")
          .value(model.entryAmount)
          .on("input", ({ value }) => TransactionsMessage.UpdatedEntryAmount({ value })),
        h.select
          .value(model.entryKind)
          .on("change", ({ value }) => TransactionsMessage.UpdatedEntryKind({ value: value as "expense" | "income" | "transfer" }))
          .children(
            h.option.attr("value", "expense").children("Expense"),
            h.option.attr("value", "income").children("Income"),
            h.option.attr("value", "transfer").children("Transfer")
          ),
        accountOptions(model.entryAccountId, (value) => TransactionsMessage.UpdatedEntryAccount({ value })),
        model.entryKind === "transfer"
          ? accountOptions(model.entryOtherAccountId, (value) => TransactionsMessage.UpdatedEntryOtherAccount({ value }))
          : h.select
            .value(model.entryCategoryId)
            .on("change", ({ value }) => TransactionsMessage.UpdatedEntryCategory({ value }))
            .children(
              h.option.attr("value", "").children("— no category —"),
              ...categories.map((c) => h.option.attr("value", c.id).children(c.name))
            ),
        h.button.disabled(h.isRunning(DoPostEntry)).children("Post entry")
      ),
      h.h2("Import / export"),
      h.p(h.code("CSV format: date,description,amount[,category]")),
      h.form.children(
        accountOptions(model.importAccountId, (value) => TransactionsMessage.UpdatedImportAccount({ value })),
        h.input
          .attr("type", "file")
          .attr("accept", ".csv,text/csv")
          .value("")
          .on("change", ({ files }) =>
            files.length > 0 && files[0] !== undefined ? TransactionsMessage.ChoseCsvFile({ file: files[0] }) : undefined)
      ),
      h.p(
        h.button.disabled(h.isRunning(DoExportCsv)).on("click", TransactionsMessage.ExportedCsv()).children("Export entries.csv"),
        " ",
        h.button.disabled(h.isRunning(DoExportJson)).on("click", TransactionsMessage.ExportedJson()).children("Export full JSON")
      ),
      h.h2("Journal"),
      AsyncResult.match(h.queries.entries, {
        onInitial: () => h.p("Loading…"),
        onFailure: () => h.p.attr("role", "alert").children("Couldn't load entries."),
        onSuccess: ({ value }) =>
          h.ul.attr("aria-label", "Entries").children(
            value.map((entry) =>
              h.li.key(entry.id).children(
                `${entry.reconciled ? "✓ " : ""}${entry.date.toISOString().slice(0, 10)} — ${entry.description} — ${entry.postings.map((p) => formatAmount(p.amount)).join(" / ")}`,
                entry.reverses === undefined
                  ? h.button
                    .attr("type", "button")
                    .disabled(h.isRunning(DoReverse))
                    .on("click", TransactionsMessage.ReversedEntry({ entryId: entry.id }))
                    .children("Reverse")
                  : h.span(" (reversal)")
              )
            )
          )
      })
    )
  }
})

export const TransactionsPage = Component.provide(TransactionsDef, [
  LoadEntries.layer,
  LoadOverview.layer,
  LoadCategories.layer,
  DoPostEntry.layer,
  DoReverse.layer,
  DoImportCsv.layer,
  DoExportCsv.layer,
  DoExportJson.layer
])
