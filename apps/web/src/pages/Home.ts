import { Account, AccountType, Amount, BudgetStatus, Category, EntryStatus, Loan, RecurringPayment, format as formatAmount, zero as zeroAmount } from "@dupl3/ledger"
import { BigDecimal, Effect, Schema } from "effect"
import { HttpClientRequest, HttpClientResponse } from "effect/http"
import { authedClient } from "../api.ts"
import { AsyncResult } from "effect/reactivity"
import { Command, Component, Query, UiSchema } from "effect/ui"
import { Html, HtmlFiles } from "effect/ui/html"

const Balance = Schema.Struct({ accountId: Schema.String, balance: Amount })

const Overview = Schema.Struct({
  accounts: Schema.Array(Account),
  balances: Schema.Array(Balance)
})

class LoadOverview extends Query.Service<LoadOverview>()("app/Overview", {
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

class LoadEntries extends Query.Service<LoadEntries>()("app/Entries", {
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

const SummarySchema = Schema.Struct({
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

class LoadSummary extends Query.Service<LoadSummary>()("app/Summary", {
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

const currentMonth = () => new Date().toISOString().slice(0, 7)

class LoadBudgets extends Query.Service<LoadBudgets>()("app/Budgets", {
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

class LoadRecurring extends Query.Service<LoadRecurring>()("app/Recurring", {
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

const ForecastSchema = Schema.Array(Schema.Struct({
  accountId: Schema.String,
  name: Schema.String,
  currentBalance: Amount,
  projections: Schema.Array(Schema.Struct({
    month: Schema.String,
    delta: Amount,
    balance: Amount
  }))
}))

class LoadForecast extends Query.Service<LoadForecast>()("app/Forecast", {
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

class LoadLoans extends Query.Service<LoadLoans>()("app/Loans", {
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

const SpendingSchema = Schema.Array(Schema.Struct({
  categoryId: Schema.String,
  name: Schema.String,
  total: Amount
}))

class LoadSpending extends Query.Service<LoadSpending>()("app/Spending", {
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

class LoadCategories extends Query.Service<LoadCategories>()("app/Categories", {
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

const HomeMessage = UiSchema.TaggedEnum({
  ReceivedOverview: { overview: Overview },
  UpdatedAccountName: { value: Schema.String },
  UpdatedAccountType: { value: AccountType },
  UpdatedAccountCurrency: { value: Schema.String },
  SubmittedAccount: {},
  UpdatedEntryDate: { value: Schema.String },
  UpdatedEntryDescription: { value: Schema.String },
  UpdatedEntryAmount: { value: Schema.String },
  UpdatedEntryKind: { value: Schema.Literals(["expense", "income", "transfer"]) },
  UpdatedEntryAccount: { value: Schema.String },
  UpdatedEntryOtherAccount: { value: Schema.String },
  UpdatedEntryCategory: { value: Schema.String },
  SubmittedEntry: {},
  ChoseCsvFile: { file: Schema.instanceOf(File) },
  UpdatedImportAccount: { value: Schema.String },
  ExportedCsv: {},
  ExportedJson: {},
  SucceededAction: { notice: Schema.String },
  FailedAction: { reason: Schema.String }
})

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

class DoCreateAccount extends Command.Service<DoCreateAccount>()("app/DoCreateAccount", {
  args: { name: Schema.String, type: AccountType, currency: Schema.String },
  success: HomeMessage
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function*() {
      const client = yield* authedClient
      return (args: { name: string; type: typeof AccountType.Type; currency: string }) =>
        HttpClientRequest.post("/accounts").pipe(
          HttpClientRequest.bodyJsonUnsafe(args),
          client.execute,
          Effect.flatMap(HttpClientResponse.schemaBodyJson(Account)),
          Effect.map(() => HomeMessage.SucceededAction({ notice: `Account "${args.name}" created.` })),
          Effect.matchEffect({
            onSuccess: (message) => Effect.succeed(message),
            onFailure: (e) => Effect.flatMap(failReason(e), (reason) => Effect.succeed(HomeMessage.FailedAction({ reason })))
          })
        )
    })
  )
}

class DoPostEntry extends Command.Service<DoPostEntry>()("app/DoPostEntry", {
  args: {
    date: Schema.String,
    description: Schema.String,
    categoryId: Schema.optional(Schema.String),
    postings: Schema.Array(PostingInput)
  },
  success: HomeMessage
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
          Effect.map(() => HomeMessage.SucceededAction({ notice: `Entry "${args.description}" posted.` })),
          Effect.matchEffect({
            onSuccess: (message) => Effect.succeed(message),
            onFailure: (e) => Effect.flatMap(failReason(e), (reason) => Effect.succeed(HomeMessage.FailedAction({ reason })))
          })
        )
    })
  )
}

class DoImportCsv extends Command.Service<DoImportCsv>()("app/DoImportCsv", {
  args: { accountId: Schema.String, file: Schema.instanceOf(File) },
  success: HomeMessage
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
          return HomeMessage.SucceededAction({ notice: `Imported ${body.imported} entries from ${file.name}.` })
        }).pipe(
          Effect.matchEffect({
            onSuccess: (message) => Effect.succeed(message),
            onFailure: (e) => Effect.flatMap(failReason(e), (reason) => Effect.succeed(HomeMessage.FailedAction({ reason })))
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

class DoExportCsv extends Command.Service<DoExportCsv>()("app/DoExportCsv", {
  args: {},
  success: HomeMessage
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function*() {
      const client = yield* authedClient
      return () =>
        Effect.gen(function*() {
          const text = yield* responseText(yield* client.get("/export/entries.csv"))
          yield* download("entries.csv", text, "text/csv")
          return HomeMessage.SucceededAction({ notice: "Exported entries.csv." })
        }).pipe(
          Effect.matchEffect({
            onSuccess: (message) => Effect.succeed(message),
            onFailure: (e) => Effect.flatMap(failReason(e), (reason) => Effect.succeed(HomeMessage.FailedAction({ reason })))
          })
        )
    })
  )
}

class DoExportJson extends Command.Service<DoExportJson>()("app/DoExportJson", {
  args: {},
  success: HomeMessage
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function*() {
      const client = yield* authedClient
      return () =>
        Effect.gen(function*() {
          const text = yield* responseText(yield* client.get("/export/all.json"))
          yield* download("dupl3-export.json", text, "application/json")
          return HomeMessage.SucceededAction({ notice: "Exported dupl3-export.json (full workspace)." })
        }).pipe(
          Effect.matchEffect({
            onSuccess: (message) => Effect.succeed(message),
            onFailure: (e) => Effect.flatMap(failReason(e), (reason) => Effect.succeed(HomeMessage.FailedAction({ reason })))
          })
        )
    })
  )
}

interface BarItem {
  readonly key: string
  readonly label: string
  readonly value: string
}

const HomeModel = Schema.Struct({
  refresh: Schema.Number,
  notice: Schema.NullOr(Schema.String),
  accountName: Schema.String,
  accountType: AccountType,
  accountCurrency: Schema.String,
  entryDate: Schema.String,
  entryDescription: Schema.String,
  entryAmount: Schema.String,
  entryKind: Schema.Literals(["expense", "income", "transfer"]),
  entryAccountId: Schema.String,
  entryOtherAccountId: Schema.String,
  entryCategoryId: Schema.String,
  importAccountId: Schema.String
})

const HomeDef = Html.component({
  name: "Home",
  model: HomeModel,
  message: HomeMessage,
  queries: {
    overview: {
      query: LoadOverview,
      args: ({ model }) => ({ refresh: model.refresh }),
      onChange: (result) =>
        AsyncResult.isSuccess(result) && !result.waiting
          ? HomeMessage.ReceivedOverview({ overview: result.value })
          : undefined
    },
    entries: {
      query: LoadEntries,
      args: ({ model }) => ({ refresh: model.refresh })
    },
    summary: {
      query: LoadSummary,
      args: ({ model }) => ({ refresh: model.refresh })
    },
    categories: {
      query: LoadCategories,
      args: ({ model }) => ({ refresh: model.refresh })
    },
    budgets: {
      query: LoadBudgets,
      args: ({ model }) => ({ month: currentMonth(), refresh: model.refresh })
    },
    recurring: {
      query: LoadRecurring,
      args: ({ model }) => ({ refresh: model.refresh })
    },
    forecast: {
      query: LoadForecast,
      args: ({ model }) => ({ until: new Date(Date.now() + 90 * 24 * 3600 * 1000).toISOString().slice(0, 10), refresh: model.refresh })
    },
    loans: {
      query: LoadLoans,
      args: ({ model }) => ({ refresh: model.refresh })
    },
    spending: {
      query: LoadSpending,
      args: ({ model }) => ({ month: currentMonth(), refresh: model.refresh })
    }
  }
}).make({
  init: () => ({
    refresh: 0,
    notice: null,
    accountName: "",
    accountType: "Asset" as const,
    accountCurrency: "EUR",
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
    ReceivedOverview: ($) => $.model,
    UpdatedAccountName: ($, { value }) => $.evolve({ accountName: value }),
    UpdatedAccountType: ($, { value }) => $.evolve({ accountType: value }),
    UpdatedAccountCurrency: ($, { value }) => $.evolve({ accountCurrency: value }),
    SubmittedAccount: ($) =>
      $.run(DoCreateAccount.make({
        name: $.model.accountName,
        type: $.model.accountType,
        currency: $.model.accountCurrency
      })),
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
      const signed = m.entryKind === "income" ? `-${m.entryAmount}` : m.entryAmount
      const postings =
        m.entryKind === "transfer"
          ? [
              { accountId: m.entryOtherAccountId, amount: m.entryAmount },
              { accountId: m.entryAccountId, amount: `-${m.entryAmount}` }
            ]
          : m.entryKind === "income"
            ? [
                { accountId: m.entryAccountId, amount: m.entryAmount },
                { accountId: counterpart, amount: signed }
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
    ChoseCsvFile: ($, { file }) => $.run(DoImportCsv.make({ accountId: $.model.importAccountId, file })),
    UpdatedImportAccount: ($, { value }) => $.evolve({ importAccountId: value }),
    ExportedCsv: ($) => $.run(DoExportCsv.make({})),
    ExportedJson: ($) => $.run(DoExportJson.make({})),
    SucceededAction: ($, { notice }) =>
      $.evolve({
        notice,
        refresh: $.model.refresh + 1,
        accountName: "",
        entryDescription: "",
        entryAmount: ""
      }),
    FailedAction: ($, { reason }) => $.evolve({ notice: `Error: ${reason}` })
  },
  view: (h, model) => {
    // A pure-CSS bar chart: one bar per item, height proportional to its share
    // of the max. Percentages are display-only; amounts stay exact BigDecimals.
    const barChart = (items: ReadonlyArray<BarItem>) => {
      const max = Math.max(...items.map((i) => Number(i.value)), 1)
      return h.div
        .style({ display: "flex", alignItems: "flex-end", gap: "6px", height: "120px", padding: "8px 0" })
        .children(
          items.map((item) =>
            h.div
              .style({
                width: "28px",
                height: `${Math.max((Number(item.value) / max) * 100, 2)}%`,
                background: "#4f46e5",
                borderRadius: "2px"
              })
              .attr("title", `${item.label}: ${item.value}`)
          )
        )
    }
    const accounts = AsyncResult.isSuccess(h.queries.overview) ? h.queries.overview.value.accounts : []
    const categories = AsyncResult.isSuccess(h.queries.categories) ? h.queries.categories.value : []
    const accountOptions = (selected: string, onChange: (value: string) => typeof HomeMessage.Type) =>
      h.select
        .attr("required", "true")
        .value(selected)
        .on("change", ({ value }) => onChange(value))
        .children(
          h.option.attr("value", "").attr("disabled", "true").children("— account —"),
          ...accounts.map((a) => h.option.attr("value", a.id).children(`${a.name} (${a.type})`))
        )
    return h.div(
      h.h1("Dupl3"),
      model.notice !== null && h.p.attr("role", "status").children(model.notice),
      h.h2("New account"),
      h.form.on("submit", HomeMessage.SubmittedAccount()).children(
        h.input
          .attr("placeholder", "Name")
          .attr("required", "true")
          .value(model.accountName)
          .on("input", ({ value }) => HomeMessage.UpdatedAccountName({ value })),
        h.select
          .value(model.accountType)
          .on("change", ({ value }) => HomeMessage.UpdatedAccountType({ value: value as typeof AccountType.Type }))
          .children(...AccountType.literals.map((t) => h.option.attr("value", t).children(t))),
        h.input
          .attr("placeholder", "Currency")
          .attr("required", "true")
          .value(model.accountCurrency)
          .on("input", ({ value }) => HomeMessage.UpdatedAccountCurrency({ value })),
        h.button.disabled(h.isRunning(DoCreateAccount)).children("Create account")
      ),
      h.h2("New entry"),
      h.form.on("submit", HomeMessage.SubmittedEntry()).children(
        h.input
          .attr("type", "date")
          .attr("required", "true")
          .value(model.entryDate)
          .on("input", ({ value }) => HomeMessage.UpdatedEntryDate({ value })),
        h.input
          .attr("placeholder", "Description")
          .attr("required", "true")
          .value(model.entryDescription)
          .on("input", ({ value }) => HomeMessage.UpdatedEntryDescription({ value })),
        h.input
          .attr("placeholder", "Amount")
          .attr("required", "true")
          .attr("inputmode", "decimal")
          .value(model.entryAmount)
          .on("input", ({ value }) => HomeMessage.UpdatedEntryAmount({ value })),
        h.select
          .value(model.entryKind)
          .on("change", ({ value }) => HomeMessage.UpdatedEntryKind({ value: value as "expense" | "income" | "transfer" }))
          .children(
            h.option.attr("value", "expense").children("Expense"),
            h.option.attr("value", "income").children("Income"),
            h.option.attr("value", "transfer").children("Transfer")
          ),
        accountOptions(model.entryAccountId, (value) => HomeMessage.UpdatedEntryAccount({ value })),
        model.entryKind === "transfer"
          ? accountOptions(model.entryOtherAccountId, (value) => HomeMessage.UpdatedEntryOtherAccount({ value }))
          : h.select
            .value(model.entryCategoryId)
            .on("change", ({ value }) => HomeMessage.UpdatedEntryCategory({ value }))
            .children(
              h.option.attr("value", "").children("— no category —"),
              ...categories.map((c) => h.option.attr("value", c.id).children(c.name))
            ),
        h.button.disabled(h.isRunning(DoPostEntry)).children("Post entry")
      ),
      h.h2("Import / export"),
      h.p("Bank CSV format: "),
      h.p(h.code("date,description,amount[,category]")),
      h.form.children(
        accountOptions(model.importAccountId, (value) => HomeMessage.UpdatedImportAccount({ value })),
        h.input
          .attr("type", "file")
          .attr("accept", ".csv,text/csv")
          .value("")
          .on("change", ({ files }) =>
            files.length > 0 && files[0] !== undefined ? HomeMessage.ChoseCsvFile({ file: files[0] }) : undefined)
      ),
      h.p(" ",
        h.button.disabled(h.isRunning(DoExportCsv)).on("click", HomeMessage.ExportedCsv()).children("Export entries.csv"),
        " ",
        h.button.disabled(h.isRunning(DoExportJson)).on("click", HomeMessage.ExportedJson()).children("Export full JSON")
      ),
      AsyncResult.match(h.queries.summary, {
        onInitial: () => h.p("Loading…"),
        onFailure: () => h.p.attr("role", "alert").children("Couldn't load summary."),
        onSuccess: ({ value }) =>
          h.section(
            h.h2("Overview"),
            h.p(`Net worth: ${formatAmount(value.netWorth)}`),
            h.p(`Income: ${formatAmount(value.income)} · Expenses: ${formatAmount(value.expenses)}`),
            h.ul.attr("aria-label", "Expenses by category").children(
              value.byCategory
                .filter((c) => c.name !== "Uncategorized" || true)
                .map((c) => h.li.key(c.categoryId).children(`${c.name}: ${formatAmount(c.total)}`))
            )
          )
      }),
      AsyncResult.match(h.queries.overview, {
        onInitial: () => h.p("Loading…"),
        onFailure: () => h.p.attr("role", "alert").children("API unreachable."),
        onSuccess: ({ value }) => {
          const balances = new Map(value.balances.map((b) => [b.accountId, formatAmount(b.balance)]))
          return h.ul.attr("aria-label", "Accounts").children(
            value.accounts.map((account) =>
              h.li.key(account.id).children(
                `${account.name} (${account.type}): ${balances.get(account.id) ?? "0"} ${account.currency}`
              )
            )
          )
        }
      }),
      h.h2("Insights"),
      h.h3(`Spending by category — ${currentMonth()}`),
      AsyncResult.match(h.queries.spending, {
        onInitial: () => h.p("Loading…"),
        onFailure: () => h.p.attr("role", "alert").children("Couldn't load spending."),
        onSuccess: ({ value }) =>
          value.length === 0
            ? h.p("No spending this month.")
            : barChart(value.map((c) => ({ key: c.categoryId, label: c.name, value: formatAmount(c.total) })))
      }),
      h.h3("Projected balance by month"),
      AsyncResult.match(h.queries.forecast, {
        onInitial: () => h.p("Loading…"),
        onFailure: () => h.p.attr("role", "alert").children("Couldn't load forecast."),
        onSuccess: ({ value }) => {
          const byMonth = new Map<string, string>()
          for (const f of value) {
            for (const p of f.projections) {
              const prev = byMonth.get(p.month)
              byMonth.set(p.month, prev === undefined ? formatAmount(p.balance) : sumAmounts(prev, formatAmount(p.balance)))
            }
          }
          const items = [...byMonth.entries()].sort((a, b) => a[0].localeCompare(b[0]))
          return items.length === 0 ? h.p("No projections.") : barChart(items.map(([month, balance]) => ({ key: month, label: month, value: balance })))
        }
      }),
      h.h2("Budgets"),
      AsyncResult.match(h.queries.budgets, {
        onInitial: () => h.p("Loading…"),
        onFailure: () => h.p.attr("role", "alert").children("Couldn't load budgets."),
        onSuccess: ({ value }) =>
          value.length === 0
            ? h.p("No budgets yet.")
            : h.ul.attr("aria-label", "Budgets").children(
                value.map((b) => {
                  const pct = Math.min((Number(formatAmount(b.spent)) / Math.max(Number(formatAmount(b.amount)), 1)) * 100, 100)
                  return h.li.key(b.budgetId).children(
                    `${b.name}: ${formatAmount(b.spent)} / ${formatAmount(b.amount)} (left: ${formatAmount(b.remaining)}) `,
                    h.span
                      .style({
                        display: "inline-block",
                        width: "120px",
                        height: "8px",
                        background: "#e5e7eb",
                        borderRadius: "4px",
                        verticalAlign: "middle"
                      })
                      .children(
                        h.span.style({
                          display: "block",
                          width: `${pct}%`,
                          height: "100%",
                          background: "#4f46e5",
                          borderRadius: "4px"
                        })
                      )
                  )
                })
              )
      }),
      h.h2("Recurring"),
      AsyncResult.match(h.queries.recurring, {
        onInitial: () => h.p("Loading…"),
        onFailure: () => h.p.attr("role", "alert").children("Couldn't load recurring payments."),
        onSuccess: ({ value }) =>
          value.length === 0
            ? h.p("No recurring payments yet.")
            : h.ul.attr("aria-label", "Recurring payments").children(
                value.map((r) =>
                  h.li.key(r.id).children(
                    `${r.description}: ${formatAmount(r.amount)} — next ${r.nextDate.toISOString().slice(0, 10)} (day ${r.dayOfMonth})`
                  )
                )
              )
      }),
      h.h2("Forecast"),
      AsyncResult.match(h.queries.forecast, {
        onInitial: () => h.p("Loading…"),
        onFailure: () => h.p.attr("role", "alert").children("Couldn't load forecast."),
        onSuccess: ({ value }) =>
          h.ul.attr("aria-label", "Forecast").children(
            value.flatMap((f) =>
              f.projections.map((p) =>
                h.li.key(`${f.accountId}-${p.month}`).children(
                  `${f.name} ${p.month}: ${formatAmount(p.delta)} → ${formatAmount(p.balance)}`
                )
              )
            )
          )
      }),
      h.h2("Loans"),
      AsyncResult.match(h.queries.loans, {
        onInitial: () => h.p("Loading…"),
        onFailure: () => h.p.attr("role", "alert").children("Couldn't load loans."),
        onSuccess: ({ value }) =>
          value.length === 0
            ? h.p("No loans yet.")
            : h.ul.attr("aria-label", "Loans").children(
                value.map((loan) => {
                  const remaining = loan.schedule[loan.paidMonths]?.balance ?? zeroAmount
                  return h.li.key(loan.id).children(
                    `${loan.name}: ${formatAmount(remaining)} left (${loan.paidMonths}/${loan.months} paid) of ${formatAmount(loan.principal)} @ ${formatAmount(loan.annualRate)}`
                  )
                })
              )
      }),
      h.h2("Journal"),
      AsyncResult.match(h.queries.entries, {
        onInitial: () => h.p("Loading…"),
        onFailure: () => h.p.attr("role", "alert").children("Couldn't load entries."),
        onSuccess: ({ value }) =>
          h.ul.attr("aria-label", "Entries").children(
            value.map((entry) =>
              h.li.key(entry.id).children(
                `${entry.reconciled ? "✓ " : ""}${entry.date.toISOString().slice(0, 10)} — ${entry.description} — ${entry.postings.map((p) => formatAmount(p.amount)).join(" / ")}`
              )
            )
          )
      })
    )
  }
})

export const Home = Component.provide(HomeDef, [
  LoadOverview.layer,
  LoadEntries.layer,
  LoadSummary.layer,
  LoadCategories.layer,
  LoadBudgets.layer,
  LoadRecurring.layer,
  LoadForecast.layer,
  LoadLoans.layer,
  LoadSpending.layer,
  DoCreateAccount.layer,
  DoPostEntry.layer,
  DoImportCsv.layer,
  DoExportCsv.layer,
  DoExportJson.layer
])

// Display-only addition of formatted amounts (the ledger itself never floats).
const sumAmounts = (a: string, b: string): string =>
  BigDecimal.format(BigDecimal.sum(BigDecimal.fromStringUnsafe(a), BigDecimal.fromStringUnsafe(b)))
