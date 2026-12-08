import {
  Account,
  Budget,
  Category,
  EntryStatus,
  ImportPreview,
  ImportedStatement,
  JournalEntry,
  Loan,
  NewEntry,
  RecurringPayment,
  StatementFormat,
  format as formatAmount
} from "@dupl3/ledger"
import { Effect, Schema } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import { currentLedger } from "../session.ts"

const idParam = HttpRouter.schemaPathParams(Schema.Struct({ id: Schema.String }))
const entryJson = HttpServerResponse.schemaJson(JournalEntry)
const importBody = HttpServerRequest.schemaBodyJson(Schema.Struct({
  accountId: Schema.String,
  // A bank statement, not a database dump.
  csv: Schema.String.check(Schema.isMaxLength(5_000_000)),
  // Detected from the file when omitted.
  format: Schema.optional(StatementFormat)
}))

// A text cell a spreadsheet would run as a formula (=, +, -, @) is prefixed
// with a quote: an imported bank label must never execute on export.
const textCell = (value: string): string => (/^[=+\-@\t\r]/.test(value) ? `'${value}` : value)
const csvCell = (value: string): string => (/[",\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value)

const entriesCsv = (entries: ReadonlyArray<JournalEntry>): string => {
  const header = "entryId,date,description,categoryId,accountId,amount"
  const lines = entries.flatMap((entry) =>
    entry.postings.map((posting) =>
      [
        entry.id,
        entry.date.toISOString().slice(0, 10),
        textCell(entry.description),
        entry.categoryId ?? "",
        posting.accountId,
        formatAmount(posting.amount)
      ].map(csvCell).join(",")
    )
  )
  return [header, ...lines].join("\n") + "\n"
}

const Export = Schema.Struct({
  version: Schema.Literal(1),
  exportedAt: Schema.String,
  accounts: Schema.Array(Account),
  categories: Schema.Array(Category),
  entries: Schema.Array(EntryStatus),
  budgets: Schema.Array(Budget),
  recurring: Schema.Array(RecurringPayment),
  loans: Schema.Array(Loan)
})

export const EntryRoutes = HttpRouter.addAll([
  HttpRouter.route("GET", "/api/entries", Effect.gen(function*() {
    return yield* HttpServerResponse.schemaJson(Schema.Array(EntryStatus))(yield* (yield* currentLedger).listEntries)
  })),
  HttpRouter.route("POST", "/api/entries", Effect.gen(function*() {
    const ledger = yield* currentLedger
    const input = yield* HttpServerRequest.schemaBodyJson(NewEntry)
    return yield* entryJson(yield* ledger.post(input), { status: 201 })
  })),
  // The original stays intact; a new entry with negated postings is posted.
  // Idempotent per original entry.
  HttpRouter.route("POST", "/api/entries/:id/reverse", Effect.gen(function*() {
    const ledger = yield* currentLedger
    const { id } = yield* idParam
    return yield* entryJson(yield* ledger.reverse(id))
  })),
  HttpRouter.route("POST", "/api/entries/:id/reconcile", Effect.gen(function*() {
    const ledger = yield* currentLedger
    yield* ledger.reconcile((yield* idParam).id)
    return HttpServerResponse.empty({ status: 204 })
  })),
  HttpRouter.route("DELETE", "/api/entries/:id/reconcile", Effect.gen(function*() {
    const ledger = yield* currentLedger
    yield* ledger.unreconcile((yield* idParam).id)
    return HttpServerResponse.empty({ status: 204 })
  })),
  HttpRouter.route("POST", "/api/import", Effect.gen(function*() {
    const ledger = yield* currentLedger
    const body = yield* importBody
    return yield* HttpServerResponse.schemaJson(ImportedStatement)(yield* ledger.importCsv(body))
  })),
  // What the import would do, nothing written: the format used and the rows.
  HttpRouter.route("POST", "/api/import/preview", Effect.gen(function*() {
    const ledger = yield* currentLedger
    const body = yield* importBody
    return yield* HttpServerResponse.schemaJson(ImportPreview)(yield* ledger.previewImport(body))
  })),
  HttpRouter.route("GET", "/api/export/entries.csv", Effect.gen(function*() {
    const ledger = yield* currentLedger
    return HttpServerResponse.text(entriesCsv(yield* ledger.listEntries), {
      contentType: "text/csv; charset=utf-8",
      headers: { "content-disposition": "attachment; filename=\"entries.csv\"" }
    })
  })),
  // The whole workspace as JSON: data portability without lock-in.
  HttpRouter.route("GET", "/api/export/all.json", Effect.gen(function*() {
    const ledger = yield* currentLedger
    const data = yield* Effect.all({
      accounts: ledger.listAccounts,
      categories: ledger.listCategories,
      entries: ledger.listEntries,
      budgets: ledger.listBudgets,
      recurring: ledger.listRecurring,
      loans: ledger.listLoans
    })
    return yield* HttpServerResponse.schemaJson(Export)(
      { version: 1, exportedAt: new Date().toISOString(), ...data },
      { headers: { "content-disposition": "attachment; filename=\"dupl3-export.json\"" } }
    )
  }))
])
