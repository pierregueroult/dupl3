import { Account, Amount, BudgetStatus, EntryStatus, Loan, RecurringPayment, format as formatAmount, zero as zeroAmount } from "@dupl3/ledger"
import { Effect, Schema } from "effect"
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http"
import { AsyncResult } from "effect/reactivity"
import { Component, Query, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"

const Balance = Schema.Struct({ accountId: Schema.String, balance: Amount })

const Overview = Schema.Struct({
  accounts: Schema.Array(Account),
  balances: Schema.Array(Balance)
})

class LoadOverview extends Query.Service<LoadOverview>()("app/Overview", {
  args: {},
  success: Overview,
  staleTime: "5 seconds"
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function*() {
      const client = (yield* HttpClient.HttpClient).pipe(
        HttpClient.mapRequestInput(HttpClientRequest.prependUrl("/api")),
        HttpClient.filterStatusOk
      )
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
  args: {},
  success: Schema.Array(EntryStatus),
  staleTime: "5 seconds"
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function*() {
      const client = (yield* HttpClient.HttpClient).pipe(
        HttpClient.mapRequestInput(HttpClientRequest.prependUrl("/api")),
        HttpClient.filterStatusOk
      )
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
  args: {},
  success: SummarySchema,
  staleTime: "5 seconds"
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function*() {
      const client = (yield* HttpClient.HttpClient).pipe(
        HttpClient.mapRequestInput(HttpClientRequest.prependUrl("/api")),
        HttpClient.filterStatusOk
      )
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
  args: { month: Schema.String },
  success: Schema.Array(BudgetStatus),
  staleTime: "5 seconds"
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function*() {
      const client = (yield* HttpClient.HttpClient).pipe(
        HttpClient.mapRequestInput(HttpClientRequest.prependUrl("/api")),
        HttpClient.filterStatusOk
      )
      return ({ month }) =>
        client.get("/budgets/status", { urlParams: { month } }).pipe(
          Effect.flatMap(HttpClientResponse.schemaBodyJson(Schema.Array(BudgetStatus))),
          Effect.orDie
        )
    })
  )
}

class LoadRecurring extends Query.Service<LoadRecurring>()("app/Recurring", {
  args: {},
  success: Schema.Array(RecurringPayment),
  staleTime: "30 seconds"
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function*() {
      const client = (yield* HttpClient.HttpClient).pipe(
        HttpClient.mapRequestInput(HttpClientRequest.prependUrl("/api")),
        HttpClient.filterStatusOk
      )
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
  args: { until: Schema.String },
  success: ForecastSchema,
  staleTime: "30 seconds"
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function*() {
      const client = (yield* HttpClient.HttpClient).pipe(
        HttpClient.mapRequestInput(HttpClientRequest.prependUrl("/api")),
        HttpClient.filterStatusOk
      )
      return ({ until }) =>
        client.get("/forecast", { urlParams: { until } }).pipe(
          Effect.flatMap(HttpClientResponse.schemaBodyJson(ForecastSchema)),
          Effect.orDie
        )
    })
  )
}

class LoadLoans extends Query.Service<LoadLoans>()("app/Loans", {
  args: {},
  success: Schema.Array(Loan),
  staleTime: "30 seconds"
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function*() {
      const client = (yield* HttpClient.HttpClient).pipe(
        HttpClient.mapRequestInput(HttpClientRequest.prependUrl("/api")),
        HttpClient.filterStatusOk
      )
      return () =>
        client.get("/loans").pipe(
          Effect.flatMap(HttpClientResponse.schemaBodyJson(Schema.Array(Loan))),
          Effect.orDie
        )
    })
  )
}

const HomeMessage = UiSchema.TaggedEnum({
  ReceivedOverview: { overview: Overview }
})

const HomeDef = Html.component({
  name: "Home",
  model: Schema.Struct({}),
  message: HomeMessage,
  queries: {
    overview: {
      query: LoadOverview,
      args: () => ({}),
      onChange: (result) =>
        AsyncResult.isSuccess(result) && !result.waiting
          ? HomeMessage.ReceivedOverview({ overview: result.value })
          : undefined
    },
    entries: {
      query: LoadEntries,
      args: () => ({})
    },
    summary: {
      query: LoadSummary,
      args: () => ({})
    },
    budgets: {
      query: LoadBudgets,
      args: () => ({ month: currentMonth() })
    },
    recurring: {
      query: LoadRecurring,
      args: () => ({})
    },
    forecast: {
      query: LoadForecast,
      args: () => ({ until: new Date(Date.now() + 90 * 24 * 3600 * 1000).toISOString().slice(0, 10) })
    },
    loans: {
      query: LoadLoans,
      args: () => ({})
    }
  }
}).make({
  init: () => ({}),
  update: {
    ReceivedOverview: ($) => $.model
  },
  view: (h) =>
    h.div(
      h.h1("Dupl3"),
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
      h.h2("Budgets"),
      AsyncResult.match(h.queries.budgets, {
        onInitial: () => h.p("Loading…"),
        onFailure: () => h.p.attr("role", "alert").children("Couldn't load budgets."),
        onSuccess: ({ value }) =>
          value.length === 0
            ? h.p("No budgets yet.")
            : h.ul.attr("aria-label", "Budgets").children(
                value.map((b) =>
                  h.li.key(b.budgetId).children(
                    `${b.name}: ${formatAmount(b.spent)} / ${formatAmount(b.amount)} (left: ${formatAmount(b.remaining)})`
                  )
                )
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
})

export const Home = Component.provide(HomeDef, [LoadOverview.layer, LoadEntries.layer, LoadSummary.layer, LoadBudgets.layer, LoadRecurring.layer, LoadForecast.layer, LoadLoans.layer])
