import { type Amount, isNegative, isZero } from "@dupl3/ledger"
import { Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Component, UiSchema, type View } from "effect/ui"
import { Html } from "effect/ui/html"
import { type AccountLine, type CashPoint, accountGroups, cashAhead, loanView, spendingRows, upcoming } from "../dashboardData.ts"
import { formatMoney, minus, toNumber, total } from "../money.ts"
import { counted } from "../plural.ts"
import {
  LoadBudgets,
  LoadForecast,
  LoadLoans,
  LoadOverview,
  LoadRecurring,
  LoadSpending,
  LoadSummary,
  LoadTrialBalance,
  currentMonth
} from "../queries.ts"
import { AppRoute } from "../routes.ts"
import { ui } from "../ui.ts"
import { viewKit } from "../view.ts"

// Read-only: writes happen on the other pages.
const DashboardMessage = UiSchema.TaggedEnum({})

const DashboardModel = Schema.Struct({ refresh: Schema.Number })

const FORECAST_DAYS = 180
const DAY_MS = 24 * 3600 * 1000

const monthName = (month: string): string =>
  new Date(`${month}-01T00:00:00Z`).toLocaleString("en", { month: "short", timeZone: "UTC" })

const longMonth = (month: string): string =>
  new Date(`${month}-01T00:00:00Z`).toLocaleString("en", { month: "long", year: "numeric", timeZone: "UTC" })

const dayName = (date: Date): string =>
  date.toLocaleString("en", { day: "numeric", month: "short", timeZone: "UTC" })

// Axis labels only: rounded on purpose, never used for a figure people read.
const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 })

const DashboardDef = Html.component({
  name: "Dashboard",
  model: DashboardModel,
  message: DashboardMessage,
  queries: {
    summary: { query: LoadSummary, args: ({ model }) => ({ refresh: model.refresh }) },
    trial: { query: LoadTrialBalance, args: ({ model }) => ({ refresh: model.refresh }) },
    overview: { query: LoadOverview, args: ({ model }) => ({ refresh: model.refresh }) },
    forecast: {
      query: LoadForecast,
      args: ({ model }) => ({
        until: new Date(Date.now() + FORECAST_DAYS * DAY_MS).toISOString().slice(0, 10),
        refresh: model.refresh
      })
    },
    spending: { query: LoadSpending, args: ({ model }) => ({ month: currentMonth(), refresh: model.refresh }) },
    budgets: { query: LoadBudgets, args: ({ model }) => ({ month: currentMonth(), refresh: model.refresh }) },
    loans: { query: LoadLoans, args: ({ model }) => ({ refresh: model.refresh }) },
    recurring: { query: LoadRecurring, args: ({ model }) => ({ refresh: model.refresh }) }
  }
}).make({
  init: () => ({ refresh: 0 }),
  update: {},
  view: (h) => {
    const kit = viewKit(h)
    const money = kit.money
    const failed = kit.loadFailed
    const emptyState = kit.empty
    const loading = () => h.div.class("h-6 w-32 animate-pulse rounded bg-sunken").attr("aria-label", "Loading")
    const panel = (title: string, note: string | undefined, span: "one" | "two" | "three", body: View.Input<never, never>) =>
      kit.panel(title, note, span === "two" ? "lg:col-span-2" : span === "three" ? "lg:col-span-3" : false, body)

    // ---- Headline figures -----------------------------------------------
    const stat = (label: string, value: View.Input<never, never>, detail: string) =>
      h.div.class("flex flex-col gap-1 rounded-lg border border-line bg-surface p-5").children(
        h.p.class("text-sm text-muted").children(label),
        h.p.class("text-2xl font-semibold tracking-tight text-ink sm:text-3xl").children(value),
        h.p.class("text-xs text-subtle").children(detail)
      )

    const netWorth = AsyncResult.match(h.queries.summary, {
      onInitial: () => stat("Net worth", loading(), "What you own minus what you owe"),
      onFailure: () => stat("Net worth", "-", "Could not be loaded"),
      onSuccess: ({ value }) => stat("Net worth", money(value.netWorth), "What you own minus what you owe")
    })

    const cashToday = AsyncResult.match(h.queries.overview, {
      onInitial: () => stat("Cash", loading(), "On your bank accounts"),
      onFailure: () => stat("Cash", "-", "Could not be loaded"),
      onSuccess: ({ value }) => {
        const held = accountGroups(value.accounts, value.balances).held
        return stat(
          "Cash",
          money(total(held.map((l) => l.amount))),
          `On ${counted(held.length, "bank account")}`
        )
      }
    })

    const spentThisMonth = AsyncResult.match(h.queries.spending, {
      onInitial: () => stat("Spent this month", loading(), longMonth(currentMonth())),
      onFailure: () => stat("Spent this month", "-", "Could not be loaded"),
      onSuccess: ({ value: spending }) => {
        const budgets = AsyncResult.isSuccess(h.queries.budgets) ? h.queries.budgets.value : []
        const rows = spendingRows(spending, budgets)
        const budgeted = rows.flatMap((r) => (r.budget === undefined ? [] : [r.budget]))
        return stat(
          "Spent this month",
          money(total(rows.map((r) => r.spent))),
          budgeted.length === 0
            ? longMonth(currentMonth())
            : `${longMonth(currentMonth())}, ${formatMoney(total(budgeted))} € budgeted`
        )
      }
    })

    // The trial balance, recomputed in COBOL, reduced to one line of proof.
    const booksCheck = AsyncResult.match(h.queries.trial, {
      onInitial: () => h.span.class("text-xs text-subtle").children("Checking the books…"),
      onFailure: () => h.span.class("text-xs text-loss").children("The books could not be checked"),
      onSuccess: ({ value }) =>
        h.span
          .class(
            "inline-flex items-center gap-2 self-start rounded-full px-3 py-1 text-xs font-medium sm:self-auto",
            value.balanced ? "bg-gain-soft text-gain" : "bg-loss-soft text-loss"
          )
          .children(
            h.span.class("size-1.5 rounded-full", value.balanced ? "bg-gain" : "bg-loss").attr("aria-hidden", "true"),
            value.balanced ? "Books balanced" : "Books out of balance"
          )
    })

    // ---- Cash forecast --------------------------------------------------
    const cashChart = (points: ReadonlyArray<CashPoint>) => {
      const width = 720
      const height = 240
      const left = 4
      const right = 56
      const top = 16
      const bottom = 32
      const values = points.map((p) => toNumber(p.cash))
      // The scale hugs the data so month-to-month changes stay visible; zero
      // enters it only when cash is projected to run out.
      const low = Math.min(...values)
      const high = Math.max(...values)
      const pad = (high - low || Math.abs(high) || 1) * 0.2
      const min = low <= 0 ? Math.min(low, 0) - pad : low - pad
      const max = high + pad
      const span = max - min
      const step = (width - left - right) / Math.max(points.length - 1, 1)
      const x = (i: number) => left + i * step
      const y = (v: number) => top + (1 - (v - min) / span) * (height - top - bottom)
      // A step line: a balance holds until the next month changes it.
      const line = points
        .map((_, i) => (i === 0 ? `M${x(0)},${y(values[0]!)}` : `H${x(i)}V${y(values[i]!)}`))
        .join("")
      const base = height - bottom
      const area = `${line}V${base}H${x(0)}Z`
      const ticks = [max - span * 0.1, min + span / 2, min + span * 0.1]
      const last = points.length - 1
      return h.svg
        .class("h-auto w-full")
        .attrs({
          viewBox: `0 0 ${width} ${height}`,
          role: "img",
          "aria-label": `Cash on your bank accounts over the next ${last} months`
        })
        .children(
          ...ticks.map((t, i) =>
            h.g.key(`tick-${i}`).children(
              h.line.class("stroke-line").attrs({ x1: `${left}`, x2: `${width - right}`, y1: `${y(t)}`, y2: `${y(t)}` }),
              h.svgText
                .class("fill-subtle text-xs")
                .attrs({ x: `${width - right + 8}`, y: `${y(t) + 4}` })
                .children(compact.format(t))
            )
          ),
          min < 0 && max > 0 &&
            h.line.class("stroke-loss").attrs({
              x1: `${left}`,
              x2: `${width - right}`,
              y1: `${y(0)}`,
              y2: `${y(0)}`,
              "stroke-dasharray": "4 4"
            }),
          h.path.class("fill-accent/10").attr("d", area),
          h.path.class("fill-none stroke-accent").attrs({ d: line, "stroke-width": "2", "stroke-linejoin": "round" }),
          ...points.map((p, i) =>
            h.g.key(p.month ?? "today").children(
              h.circle
                .class(isNegative(p.cash) ? "fill-loss" : "fill-accent", "stroke-surface")
                .attrs({ cx: `${x(i)}`, cy: `${y(values[i]!)}`, r: "3.5", "stroke-width": "2" }),
              h.svgText
                .class("fill-subtle text-xs")
                .attrs({ x: `${x(i)}`, y: `${height - 8}`, "text-anchor": i === 0 ? "start" : i === last ? "end" : "middle" })
                .children(p.month === undefined ? "Today" : monthName(p.month))
            )
          )
        )
    }

    const forecastPanel = AsyncResult.match(h.queries.overview, {
      onInitial: loading,
      onFailure: () => failed("Your accounts"),
      onSuccess: ({ value: overview }) =>
        AsyncResult.match(h.queries.forecast, {
          onInitial: loading,
          onFailure: () => failed("The forecast"),
          onSuccess: ({ value: forecast }) => {
            if (!overview.accounts.some((a) => a.type === "Asset")) {
              return emptyState("Add a bank account to see where your cash is heading.", {
                href: AppRoute.Accounts.href(),
                label: "Add an account"
              })
            }
            const points = cashAhead(overview.accounts, overview.balances, forecast)
            if (points.length < 2) {
              return emptyState("Add a recurring payment or a loan to project the months ahead.")
            }
            const lowest = points.reduce((a, b) => (toNumber(b.cash) < toNumber(a.cash) ? b : a))
            const end = points[points.length - 1]!
            return h.div.class("flex flex-col gap-4").children(
              h.dl.class("flex flex-wrap gap-x-10 gap-y-2").children(
                h.div.class("flex flex-col gap-0.5").children(
                  h.dt.class("text-xs text-subtle").children(
                    end.month === undefined ? "End of period" : `End of ${longMonth(end.month)}`
                  ),
                  h.dd.class("text-lg font-semibold text-ink").children(money(end.cash))
                ),
                h.div.class("flex flex-col gap-0.5").children(
                  h.dt.class("text-xs text-subtle").children(
                    lowest.month === undefined ? "Lowest point, today" : `Lowest point, ${longMonth(lowest.month)}`
                  ),
                  h.dd.class("text-lg font-semibold", isNegative(lowest.cash) ? "text-loss" : "text-ink").children(money(lowest.cash))
                )
              ),
              // Below a phone's width the axis labels would shrink unreadable:
              // the chart keeps its size and scrolls instead.
              h.div.class("-mx-5 overflow-x-auto px-5").children(h.div.class("min-w-xl").children(cashChart(points)))
            )
          }
        })
    })

    // ---- Accounts ---------------------------------------------------------
    const accountList = (title: string, lines: ReadonlyArray<AccountLine>) =>
      h.div.class("flex flex-col gap-1").children(
        h.h3.class("text-xs font-medium text-subtle").children(title),
        h.ul.class("flex flex-col divide-y divide-line").children(
          lines.map((l) =>
            h.li.key(l.id).class("flex items-baseline justify-between gap-4 py-2 text-sm").children(
              h.span.class("truncate text-ink").children(l.name),
              h.span.class("shrink-0 font-medium", isNegative(l.amount) ? "text-loss" : "text-ink").children(money(l.amount))
            )
          )
        )
      )

    const accountsPanel = AsyncResult.match(h.queries.overview, {
      onInitial: loading,
      onFailure: () => failed("Your accounts"),
      onSuccess: ({ value }) => {
        const groups = accountGroups(value.accounts, value.balances)
        if (groups.held.length === 0 && groups.owed.length === 0) {
          return emptyState("No accounts yet.", { href: AppRoute.Accounts.href(), label: "Add an account" })
        }
        return h.div.class("flex flex-col gap-4").children(
          groups.held.length > 0 && accountList("Bank accounts", groups.held),
          groups.owed.length > 0 && accountList("Loans and credit", groups.owed)
        )
      }
    })

    // ---- Spending against budgets -------------------------------------------
    const spendingPanel = AsyncResult.match(h.queries.spending, {
      onInitial: loading,
      onFailure: () => failed("This month's spending"),
      onSuccess: ({ value: spending }) =>
        AsyncResult.match(h.queries.budgets, {
          onInitial: loading,
          onFailure: () => failed("Your budgets"),
          onSuccess: ({ value: budgets }) => {
            const rows = spendingRows(spending, budgets)
            if (rows.length === 0) {
              return emptyState("Nothing spent yet this month.", {
                href: AppRoute.Transactions.href(),
                label: "Record an expense"
              })
            }
            const scale = Math.max(
              ...rows.map((r) => Math.max(toNumber(r.spent), r.budget === undefined ? 0 : toNumber(r.budget))),
              1
            )
            return h.ul.class("flex flex-col gap-4").children(
              rows.map((row) => {
                const spent = toNumber(row.spent)
                const budget = row.budget === undefined ? undefined : toNumber(row.budget)
                const over = budget !== undefined && spent > budget
                return h.li.key(row.categoryId).class("flex flex-col gap-1.5").children(
                  h.div.class("flex items-baseline justify-between gap-4 text-sm").children(
                    h.span.class("font-medium text-ink").children(row.name),
                    h.span.class("text-ink").children(money(row.spent))
                  ),
                  h.div.class("relative h-2 rounded-full bg-sunken").attr("aria-hidden", "true").children(
                    h.div
                      .class("h-2 rounded-full", over ? "bg-loss" : "bg-accent")
                      .style({ width: `${(spent / scale) * 100}%` }),
                    budget !== undefined &&
                      h.div
                        .class("absolute -top-1 h-4 w-0.5 rounded-full bg-ink")
                        .style({ left: `calc(${(budget / scale) * 100}% - 1px)` })
                  ),
                  row.budget !== undefined &&
                    h.p.class("text-xs", over ? "text-loss" : "text-subtle").children(
                      over
                        ? `${formatMoney(minus(row.spent, row.budget))} € over a ${formatMoney(row.budget)} € budget`
                        : `${formatMoney(minus(row.budget, row.spent))} € left of ${formatMoney(row.budget)} €`
                    )
                )
              })
            )
          }
        })
    })

    // ---- Upcoming payments ------------------------------------------------
    const upcomingPanel = AsyncResult.match(h.queries.recurring, {
      onInitial: loading,
      onFailure: () => failed("Your recurring payments"),
      onSuccess: ({ value }) =>
        value.length === 0
          ? emptyState("Rent, salary and subscriptions you set up appear here.")
          : h.ul.class("flex flex-col divide-y divide-line").children(
            upcoming(value, 6).map((r) =>
              h.li.key(r.id).class("flex items-center gap-3 py-2.5 text-sm").children(
                h.span.class("w-14 shrink-0 text-xs text-subtle").children(dayName(r.nextDate)),
                h.span.class("flex-1 truncate text-ink").children(r.description),
                h.span.class("shrink-0 font-medium", isNegative(r.amount) ? "text-ink" : "text-gain").children(
                  isNegative(r.amount) ? money(r.amount) : h.span.children("+", money(r.amount))
                )
              )
            )
          )
    })

    // ---- Loans -------------------------------------------------------------
    const loansPanel = AsyncResult.match(h.queries.loans, {
      onInitial: loading,
      onFailure: () => failed("Your loans"),
      onSuccess: ({ value }) =>
        value.length === 0
          ? emptyState("No loans. A loan you add is repaid here month by month.")
          : h.ul.class("flex flex-col gap-5").children(value.map((loan) => {
            const view = loanView(loan)
            return h.li.key(view.id).class("flex flex-col gap-2").children(
              h.div.class("flex items-baseline justify-between gap-4 text-sm").children(
                h.span.class("font-medium text-ink").children(view.name),
                h.span.class("text-ink").children(money(view.remaining), h.span.class("text-subtle").children(" left"))
              ),
              h.div.class("h-2 rounded-full bg-sunken").attr("aria-hidden", "true").children(
                h.div.class("h-2 rounded-full bg-gain").style({ width: `${view.repaidShare * 100}%` })
              ),
              h.p.class("text-xs text-subtle").children(
                `${view.paidMonths} of ${view.months} payments made on ${formatMoney(view.principal)} € borrowed.`,
                view.next !== undefined && ` Next: ${formatMoney(view.next.amount)} € on ${dayName(view.next.date)}.`
              )
            )
          }))
    })

    // ---- Trial balance -----------------------------------------------------
    const trialPanel = AsyncResult.match(h.queries.trial, {
      onInitial: loading,
      onFailure: () => failed("The trial balance"),
      onSuccess: ({ value: trial }) => {
        const lines = trial.lines.filter((l) => !isZero(l.debits) || !isZero(l.credits))
        if (lines.length === 0) {
          return emptyState("No entries yet.", { href: AppRoute.Transactions.href(), label: "Record your first entry" })
        }
        const amount = (value: Amount) => (isZero(value) ? "" : money(value))
        return h.div.class("-mx-5 overflow-x-auto").children(
          h.table.class(ui.table).children(
            kit.tableHead({ label: "Account" }, { label: "Type" }, { label: "Debits", numeric: true }, { label: "Credits", numeric: true }),
            h.tbody(lines.map((l) =>
              h.tr.key(l.accountId).children(
                h.th.class(ui.cell, "pl-5 text-left font-normal").attr("scope", "row").children(l.name),
                h.td.class(ui.cell, "text-muted").children(l.type),
                h.td.class(ui.numCell).children(amount(l.debits)),
                h.td.class(ui.numCell, "pr-5").children(amount(l.credits))
              )
            )),
            h.tfoot(h.tr(
              h.th.class("px-3 py-2.5 pl-5 text-left font-semibold").attr("scope", "row").attr("colspan", "2").children("Total"),
              h.td.class("px-3 py-2.5 text-right font-semibold tabular-nums").children(money(trial.totalDebits)),
              h.td.class("px-3 py-2.5 pr-5 text-right font-semibold tabular-nums").children(money(trial.totalCredits))
            ))
          )
        )
      }
    })

    const today = new Date().toLocaleString("en", { weekday: "long", day: "numeric", month: "long" })

    // ---- Getting started --------------------------------------------------
    // Until there is a bank account with entries, the figures above would all
    // read zero: the overview shows the way in instead.
    const hasBank = AsyncResult.isSuccess(h.queries.overview) &&
      h.queries.overview.value.accounts.some((a) => a.type === "Asset")
    const hasEntries = AsyncResult.isSuccess(h.queries.trial) &&
      h.queries.trial.value.lines.some((l) => !isZero(l.debits) || !isZero(l.credits))
    const hasPlan = (AsyncResult.isSuccess(h.queries.budgets) && h.queries.budgets.value.length > 0) ||
      (AsyncResult.isSuccess(h.queries.recurring) && h.queries.recurring.value.length > 0) ||
      (AsyncResult.isSuccess(h.queries.loans) && h.queries.loans.value.length > 0)
    const gettingStarted = AsyncResult.isSuccess(h.queries.overview) && AsyncResult.isSuccess(h.queries.trial) &&
      (!hasBank || !hasEntries)

    const steps = [
      {
        done: hasBank,
        title: "Add your bank account",
        text: "The current account your salary lands on is a good start. Add savings and credit cards whenever you like.",
        href: AppRoute.Accounts.href(),
        action: "Add an account"
      },
      {
        done: hasEntries,
        title: "Bring in your transactions",
        text: "Import the CSV statement your bank lets you download, or record a few transactions by hand.",
        href: AppRoute.Transactions.href(),
        action: "Import or record"
      },
      {
        done: hasPlan,
        title: "Plan the month",
        text: "Set budgets per category and add the rent, salary and subscriptions that come back every month.",
        href: AppRoute.Planning.href(),
        action: "Open planning"
      }
    ]
    const next = steps.findIndex((step) => !step.done)

    const onboarding = h.section.class(ui.panel, "gap-6 p-6 sm:p-8").children(
      h.div.class("flex max-w-2xl flex-col gap-2").children(
        h.h2.class("text-xl font-semibold tracking-tight text-ink").children("Welcome to dupl3"),
        h.p.class("text-sm text-muted").children(
          "Your money, kept in double-entry books: every euro that leaves one account lands in another, so the figures always add up. Three steps and the overview fills in."
        )
      ),
      h.ol.class("grid grid-cols-1 gap-4 md:grid-cols-3").children(
        steps.map((step, i) =>
          h.li
            .key(step.title)
            .class(
              "flex flex-col gap-3 rounded-lg border p-5",
              i === next ? "border-accent bg-accent-soft" : "border-line bg-surface"
            )
            .children(
              h.div.class("flex items-center gap-3").children(
                h.span
                  .class(
                    "flex size-7 shrink-0 items-center justify-center rounded-full text-sm font-semibold",
                    step.done ? "bg-gain-soft text-gain" : i === next ? "bg-accent text-white" : "bg-sunken text-muted"
                  )
                  .attr("aria-hidden", "true")
                  .children(step.done ? "✓" : String(i + 1)),
                h.h3.class("text-sm font-semibold", step.done ? "text-muted" : "text-ink").children(
                  step.title,
                  step.done && h.span.class("sr-only").children(" (done)")
                )
              ),
              h.p.class("flex-1 text-sm text-muted").children(step.text),
              step.done
                ? h.p.class("text-sm font-medium text-gain").children("Done")
                : h.a
                  .class(i === next ? ui.primaryButton : ui.secondaryButton, "self-start")
                  .attr("href", step.href)
                  .children(step.action)
            )
        )
      )
    )

    return h.div.class(ui.page).children(
      kit.pageHeader("Overview", today, !gettingStarted && booksCheck),
      gettingStarted && onboarding,
      !gettingStarted && h.div.class("grid grid-cols-1 gap-4 sm:grid-cols-3").children(netWorth, cashToday, spentThisMonth),
      !gettingStarted && h.div.class("grid grid-cols-1 gap-4 lg:grid-cols-3").children(
        panel("Cash forecast", `Month-end cash on your bank accounts, next ${FORECAST_DAYS / 30} months`, "two", forecastPanel),
        panel("Accounts", undefined, "one", accountsPanel),
        panel("Spending this month", "By category, against your budgets", "two", spendingPanel),
        h.div.class("flex min-w-0 flex-col gap-4").children(
          panel("Upcoming payments", undefined, "one", upcomingPanel),
          panel("Loans", undefined, "one", loansPanel)
        ),
        panel("Trial balance", "Debits and credits per account, recomputed in fixed-point COBOL", "three", trialPanel)
      )
    )
  }
})

export const Dashboard = Component.provide(DashboardDef, [
  LoadSummary.layer,
  LoadTrialBalance.layer,
  LoadOverview.layer,
  LoadForecast.layer,
  LoadSpending.layer,
  LoadBudgets.layer,
  LoadLoans.layer,
  LoadRecurring.layer
])
