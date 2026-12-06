import { format as formatAmount, zero as zeroAmount } from "@dupl3/ledger"
import { BigDecimal, Effect, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Component, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import {
  LoadBudgets,
  LoadForecast,
  LoadLoans,
  LoadOverview,
  LoadRecurring,
  LoadSpending,
  LoadSummary,
  MutationMessage,
  SummarySchema,
  currentMonth
} from "../queries.ts"

interface BarItem {
  readonly key: string
  readonly label: string
  readonly value: string
}

const HomeMessage = UiSchema.TaggedEnum({
  SucceededAction: { notice: Schema.String },
  FailedAction: { reason: Schema.String }
})

const HomeModel = Schema.Struct({
  refresh: Schema.Number,
  notice: Schema.NullOr(Schema.String)
})

const HomeDef = Html.component({
  name: "Home",
  model: HomeModel,
  message: HomeMessage,
  queries: {
    overview: {
      query: LoadOverview,
      args: ({ model }) => ({ refresh: model.refresh })
    },
    summary: {
      query: LoadSummary,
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
  init: () => ({ refresh: 0, notice: null }),
  update: {
    SucceededAction: ($, { notice }) => $.evolve({ notice, refresh: $.model.refresh + 1 }),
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
    return h.div(
      h.h1("Overview"),
      model.notice !== null && h.p.attr("role", "status").children(model.notice),
      AsyncResult.match(h.queries.summary, {
        onInitial: () => h.p("Loading…"),
        onFailure: () => h.p.attr("role", "alert").children("Couldn't load summary."),
        onSuccess: ({ value }) =>
          h.section(
            h.h2("Financial overview"),
            h.p(`Net worth: ${formatAmount(value.netWorth)} EUR`),
            h.p(`Income: ${formatAmount(value.income)} · Expenses: ${formatAmount(value.expenses)}`),
            h.ul.attr("aria-label", "Expenses by category").children(
              value.byCategory
                .filter((c) => c.name !== "Uncategorized" || true)
                .map((c) => h.li.key(c.categoryId).children(`${c.name}: ${formatAmount(c.total)}`))
            )
          )
      }),
      h.h2("Accounts"),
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
      })
    )
  }
})

export const Home = Component.provide(HomeDef, [
  LoadOverview.layer,
  LoadSummary.layer,
  LoadBudgets.layer,
  LoadRecurring.layer,
  LoadForecast.layer,
  LoadLoans.layer,
  LoadSpending.layer
])

// Display-only addition of formatted amounts (the ledger itself never floats).
const sumAmounts = (a: string, b: string): string =>
  BigDecimal.format(BigDecimal.sum(BigDecimal.fromStringUnsafe(a), BigDecimal.fromStringUnsafe(b)))
