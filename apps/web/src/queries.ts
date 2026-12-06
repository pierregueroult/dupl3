import { Account, AccountType, Amount, BudgetStatus, Category, EntryStatus, Loan, RecurringPayment } from "@dupl3/ledger"
import { Effect, Schema } from "effect"
import { HttpClientRequest, HttpClientResponse } from "effect/http"
import { authedClient } from "./api.ts"
import { Command, Query, UiSchema } from "effect/ui"
import { HtmlFiles } from "effect/ui/html"

// Shared mutation result messages: every write command on every page returns
// one of these, and each page handles them the same way (notice + refetch).
export const MutationMessage = UiSchema.TaggedEnum({
  SucceededAction: { notice: Schema.String },
  FailedAction: { reason: Schema.String }
})

// ---- Queries ---------------------------------------------------------------

export const Balance = Schema.Struct({ accountId: Schema.String, balance: Amount })

export const Overview = Schema.Struct({
  accounts: Schema.Array(Account),
  balances: Schema.Array(Balance)
})

export class LoadOverview extends Query.Service<LoadOverview>()("app/Overview", {
  args: { refresh: Schema.Number },
  success: Overview,
  staleTime: "5 seconds"
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function*() {
      const client = yield* authedClient
      return () =>
        Effect.all({
          accounts: client.get("/accounts").pipe(
            Effect.flatMap(HttpClientResponse.schemaBodyJson(Schema.Array(Account)))
          ),
          balances: client.get("/balances").pipe(
            Effect.flatMap(HttpClientResponse.schemaBodyJson(Schema.Array(Balance)))
          )
        }).pipe(Effect.orDie)
    })
  )
}

export class LoadEntries extends Query.Service<LoadEntries>()("app/Entries", {
  args: { refresh: Schema.Number },
  success: Schema.Array(EntryStatus),
  staleTime: "5 seconds"
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function*() {
      const client = yield* authedClient
      return () =>
        client.get("/entries").pipe(
          Effect.flatMap(HttpClientResponse.schemaBodyJson(Schema.Array(EntryStatus))),
          Effect.orDie
        )
    })
  )
}

export const SummarySchema = Schema.Struct({
  assets: Amount,
  liabilities: Amount,
  equity: Amount,
  income: Amount,
  expenses: Amount,
  netWorth: Amount,
  byCategory: Schema.Array(Schema.Struct({
    categoryId: Schema.String,
    name: Schema.String,
    total: Amount
  }))
})

export class LoadSummary extends Query.Service<LoadSummary>()("app/Summary", {
  args: { refresh: Schema.Number },
  success: SummarySchema,
  staleTime: "5 seconds"
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function*() {
      const client = yield* authedClient
      return () =>
        client.get("/summary").pipe(
          Effect.flatMap(HttpClientResponse.schemaBodyJson(SummarySchema)),
          Effect.orDie
        )
    })
  )
}

export const currentMonth = () => new Date().toISOString().slice(0, 7)

export class LoadBudgets extends Query.Service<LoadBudgets>()("app/Budgets", {
  args: { month: Schema.String, refresh: Schema.Number },
  success: Schema.Array(BudgetStatus),
  staleTime: "5 seconds"
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function*() {
      const client = yield* authedClient
      return ({ month }) =>
        client.get("/budgets/status", { urlParams: { month } }).pipe(
          Effect.flatMap(HttpClientResponse.schemaBodyJson(Schema.Array(BudgetStatus))),
          Effect.orDie
        )
    })
  )
}

export class LoadRecurring extends Query.Service<LoadRecurring>()("app/Recurring", {
  args: { refresh: Schema.Number },
  success: Schema.Array(RecurringPayment),
  staleTime: "30 seconds"
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function*() {
      const client = yield* authedClient
      return () =>
        client.get("/recurring").pipe(
          Effect.flatMap(HttpClientResponse.schemaBodyJson(Schema.Array(RecurringPayment))),
          Effect.orDie
        )
    })
  )
}

export const ForecastSchema = Schema.Array(Schema.Struct({
  accountId: Schema.String,
  name: Schema.String,
  currentBalance: Amount,
  projections: Schema.Array(Schema.Struct({
    month: Schema.String,
    delta: Amount,
    balance: Amount
  }))
}))

export class LoadForecast extends Query.Service<LoadForecast>()("app/Forecast", {
  args: { until: Schema.String, refresh: Schema.Number },
  success: ForecastSchema,
  staleTime: "30 seconds"
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function*() {
      const client = yield* authedClient
      return ({ until }) =>
        client.get("/forecast", { urlParams: { until } }).pipe(
          Effect.flatMap(HttpClientResponse.schemaBodyJson(ForecastSchema)),
          Effect.orDie
        )
    })
  )
}

export class LoadLoans extends Query.Service<LoadLoans>()("app/Loans", {
  args: { refresh: Schema.Number },
  success: Schema.Array(Loan),
  staleTime: "30 seconds"
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function*() {
      const client = yield* authedClient
      return () =>
        client.get("/loans").pipe(
          Effect.flatMap(HttpClientResponse.schemaBodyJson(Schema.Array(Loan))),
          Effect.orDie
        )
    })
  )
}

export const SpendingSchema = Schema.Array(Schema.Struct({
  categoryId: Schema.String,
  name: Schema.String,
  total: Amount
}))

export class LoadSpending extends Query.Service<LoadSpending>()("app/Spending", {
  args: { month: Schema.String, refresh: Schema.Number },
  success: SpendingSchema,
  staleTime: "5 seconds"
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function*() {
      const client = yield* authedClient
      return ({ month }) =>
        client.get("/spending", { urlParams: { month } }).pipe(
          Effect.flatMap(HttpClientResponse.schemaBodyJson(SpendingSchema)),
          Effect.orDie
        )
    })
  )
}

export class LoadCategories extends Query.Service<LoadCategories>()("app/Categories", {
  args: { refresh: Schema.Number },
  success: Schema.Array(Category),
  staleTime: "5 seconds"
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function*() {
      const client = yield* authedClient
      return () =>
        client.get("/categories").pipe(
          Effect.flatMap(HttpClientResponse.schemaBodyJson(Schema.Array(Category))),
          Effect.orDie
        )
    })
  )
}


// ---- Commands --------------------------------------------------------------

// Server error text (the API answers 4xx/5xx with a plain-text reason).
const failReason = (e: unknown): Effect.Effect<string> =>
  Effect.gen(function*() {
    const res = (e as any)?.response
    if (res === undefined) return "request failed"
    const web = HttpClientResponse.toWeb(res)
    if (web._tag === "None") return `HTTP ${res.status}`
    const text = yield* Effect.promise(() => web.value.text())
    return text.slice(0, 200) || `HTTP ${res.status}`
  })

const download = (filename: string, text: string, type: string) =>
  Effect.sync(() => {
    const url = URL.createObjectURL(new Blob([text], { type }))
    const a = document.createElement("a")
    a.href = url
    a.download = filename
    a.click()
    URL.revokeObjectURL(url)
  })

const PostingInput = Schema.Struct({ accountId: Schema.String, amount: Schema.String })

export class DoCreateAccount extends Command.Service<DoCreateAccount>()("app/DoCreateAccount", {
  args: { name: Schema.String, type: AccountType, currency: Schema.String },
  success: MutationMessage
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function*() {
      const client = yield* authedClient
      return (args: { name: string; type: typeof AccountType.Type; currency: string }) =>
        HttpClientRequest.post("/accounts").pipe(
          HttpClientRequest.bodyJsonUnsafe(args),
          client.execute,
          Effect.flatMap(HttpClientResponse.schemaBodyJson(Account)),
          Effect.map(() => MutationMessage.SucceededAction({ notice: `Account "${args.name}" created.` })),
          Effect.matchEffect({
            onSuccess: (message) => Effect.succeed(message),
            onFailure: (e) => Effect.flatMap(failReason(e), (reason) => Effect.succeed(MutationMessage.FailedAction({ reason })))
          })
        )
    })
  )
}

export class DoPostEntry extends Command.Service<DoPostEntry>()("app/DoPostEntry", {
  args: {
    date: Schema.String,
    description: Schema.String,
    categoryId: Schema.optional(Schema.String),
    postings: Schema.Array(PostingInput)
  },
  success: MutationMessage
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function*() {
      const client = yield* authedClient
      return (args: {
        date: string
        description: string
        categoryId?: string | undefined
        postings: ReadonlyArray<{ accountId: string; amount: string }>
      }) =>
        HttpClientRequest.post("/entries").pipe(
          HttpClientRequest.bodyJsonUnsafe(args),
          client.execute,
          Effect.flatMap(HttpClientResponse.schemaBodyJson(EntryStatus)),
          Effect.map(() => MutationMessage.SucceededAction({ notice: `Entry "${args.description}" posted.` })),
          Effect.matchEffect({
            onSuccess: (message) => Effect.succeed(message),
            onFailure: (e) => Effect.flatMap(failReason(e), (reason) => Effect.succeed(MutationMessage.FailedAction({ reason })))
          })
        )
    })
  )
}

export class DoImportCsv extends Command.Service<DoImportCsv>()("app/DoImportCsv", {
  args: { accountId: Schema.String, file: Schema.instanceOf(File) },
  success: MutationMessage
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function*() {
      const client = yield* authedClient
      return ({ accountId, file }: { accountId: string; file: File }) =>
        Effect.gen(function*() {
          const csv = yield* HtmlFiles.readAsText(file)
          const res = yield* HttpClientRequest.post("/import").pipe(
            HttpClientRequest.bodyJsonUnsafe({ accountId, csv }),
            client.execute
          )
          const body = yield* HttpClientResponse.schemaBodyJson(Schema.Struct({
            imported: Schema.Number,
            entries: Schema.Array(EntryStatus)
          }))(res)
          return MutationMessage.SucceededAction({ notice: `Imported ${body.imported} entries from ${file.name}.` })
        }).pipe(
          Effect.matchEffect({
            onSuccess: (message) => Effect.succeed(message),
            onFailure: (e) => Effect.flatMap(failReason(e), (reason) => Effect.succeed(MutationMessage.FailedAction({ reason })))
          })
        )
    })
  )
}

const responseText = (res: HttpClientResponse.HttpClientResponse): Effect.Effect<string> =>
  Effect.gen(function*() {
    const web = HttpClientResponse.toWeb(res)
    return web._tag === "Some" ? yield* Effect.promise(() => web.value.text()) : ""
  })

export class DoExportCsv extends Command.Service<DoExportCsv>()("app/DoExportCsv", {
  args: {},
  success: MutationMessage
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function*() {
      const client = yield* authedClient
      return () =>
        Effect.gen(function*() {
          const text = yield* responseText(yield* client.get("/export/entries.csv"))
          yield* download("entries.csv", text, "text/csv")
          return MutationMessage.SucceededAction({ notice: "Exported entries.csv." })
        }).pipe(
          Effect.matchEffect({
            onSuccess: (message) => Effect.succeed(message),
            onFailure: (e) => Effect.flatMap(failReason(e), (reason) => Effect.succeed(MutationMessage.FailedAction({ reason })))
          })
        )
    })
  )
}

export class DoExportJson extends Command.Service<DoExportJson>()("app/DoExportJson", {
  args: {},
  success: MutationMessage
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function*() {
      const client = yield* authedClient
      return () =>
        Effect.gen(function*() {
          const text = yield* responseText(yield* client.get("/export/all.json"))
          yield* download("dupl3-export.json", text, "application/json")
          return MutationMessage.SucceededAction({ notice: "Exported dupl3-export.json (full workspace)." })
        }).pipe(
          Effect.matchEffect({
            onSuccess: (message) => Effect.succeed(message),
            onFailure: (e) => Effect.flatMap(failReason(e), (reason) => Effect.succeed(MutationMessage.FailedAction({ reason })))
          })
        )
    })
  )
}


// Reverse a posted journal entry (idempotent: returns the existing reversal
// if the entry was already reversed).
export class DoReverse extends Command.Service<DoReverse>()("app/DoReverse", {
  args: { entryId: Schema.String },
  success: MutationMessage
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function*() {
      const client = yield* authedClient
      return ({ entryId }: { entryId: string }) =>
        HttpClientRequest.post(`/entries/${entryId}/reverse`).pipe(
          client.execute,
          Effect.flatMap(HttpClientResponse.schemaBodyJson(EntryStatus)),
          Effect.map(() => MutationMessage.SucceededAction({ notice: "Entry reversed." })),
          Effect.matchEffect({
            onSuccess: (message) => Effect.succeed(message),
            onFailure: (e) => Effect.flatMap(failReason(e), (reason) => Effect.succeed(MutationMessage.FailedAction({ reason })))
          })
        )
    })
  )
}

export const commandLayers = [DoCreateAccount.layer, DoPostEntry.layer, DoImportCsv.layer, DoExportCsv.layer, DoExportJson.layer, DoReverse.layer]
