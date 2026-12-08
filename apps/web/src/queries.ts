import {
  Account,
  AccountBalance,
  AccountForecast,
  BudgetStatus,
  Category,
  CategoryRule,
  CategoryTotal,
  EntryStatus,
  LedgerSummary,
  Loan,
  RecurringPayment,
  TrialBalance
} from "@dupl3/ledger"
import { Effect, Schema } from "effect"
import { Query } from "effect/ui"
import { makeApi } from "./api.ts"

// Read-only data of the pages. Every query takes the page's `refresh` nonce:
// bumping it after a write refetches.

export const Overview = Schema.Struct({
  accounts: Schema.Array(Account),
  balances: Schema.Array(AccountBalance)
})

export class LoadOverview extends Query.Service<LoadOverview>()("app/Overview", {
  args: { refresh: Schema.Number },
  success: Overview,
  staleTime: "5 seconds"
}) {
  static readonly layer = this.toLayer(Effect.map(makeApi, (api) => () =>
    Effect.all({
      accounts: api.get("/accounts", Schema.Array(Account)),
      balances: api.get("/balances", Schema.Array(AccountBalance))
    }).pipe(Effect.orDie)))
}

export class LoadEntries extends Query.Service<LoadEntries>()("app/Entries", {
  args: { refresh: Schema.Number },
  success: Schema.Array(EntryStatus),
  staleTime: "5 seconds"
}) {
  static readonly layer = this.toLayer(Effect.map(makeApi, (api) => () =>
    api.get("/entries", Schema.Array(EntryStatus)).pipe(Effect.orDie)))
}

export class LoadCategories extends Query.Service<LoadCategories>()("app/Categories", {
  args: { refresh: Schema.Number },
  success: Schema.Array(Category),
  staleTime: "5 seconds"
}) {
  static readonly layer = this.toLayer(Effect.map(makeApi, (api) => () =>
    api.get("/categories", Schema.Array(Category)).pipe(Effect.orDie)))
}

export class LoadSummary extends Query.Service<LoadSummary>()("app/Summary", {
  args: { refresh: Schema.Number },
  success: LedgerSummary,
  staleTime: "5 seconds"
}) {
  static readonly layer = this.toLayer(Effect.map(makeApi, (api) => () =>
    api.get("/summary", LedgerSummary).pipe(Effect.orDie)))
}

export class LoadRules extends Query.Service<LoadRules>()("app/Rules", {
  args: { refresh: Schema.Number },
  success: Schema.Array(CategoryRule),
  staleTime: "5 seconds"
}) {
  static readonly layer = this.toLayer(Effect.map(makeApi, (api) => () =>
    api.get("/rules", Schema.Array(CategoryRule)).pipe(Effect.orDie)))
}

export const currentMonth = (): string => new Date().toISOString().slice(0, 7)

export class LoadBudgets extends Query.Service<LoadBudgets>()("app/Budgets", {
  args: { month: Schema.String, refresh: Schema.Number },
  success: Schema.Array(BudgetStatus),
  staleTime: "5 seconds"
}) {
  static readonly layer = this.toLayer(Effect.map(makeApi, (api) => ({ month }: { month: string }) =>
    api.get("/budgets/status", Schema.Array(BudgetStatus), { month }).pipe(Effect.orDie)))
}

export class LoadSpending extends Query.Service<LoadSpending>()("app/Spending", {
  args: { month: Schema.String, refresh: Schema.Number },
  success: Schema.Array(CategoryTotal),
  staleTime: "5 seconds"
}) {
  static readonly layer = this.toLayer(Effect.map(makeApi, (api) => ({ month }: { month: string }) =>
    api.get("/spending", Schema.Array(CategoryTotal), { month }).pipe(Effect.orDie)))
}

export class LoadRecurring extends Query.Service<LoadRecurring>()("app/Recurring", {
  args: { refresh: Schema.Number },
  success: Schema.Array(RecurringPayment),
  staleTime: "30 seconds"
}) {
  static readonly layer = this.toLayer(Effect.map(makeApi, (api) => () =>
    api.get("/recurring", Schema.Array(RecurringPayment)).pipe(Effect.orDie)))
}

export class LoadForecast extends Query.Service<LoadForecast>()("app/Forecast", {
  args: { until: Schema.String, refresh: Schema.Number },
  success: Schema.Array(AccountForecast),
  staleTime: "30 seconds"
}) {
  static readonly layer = this.toLayer(Effect.map(makeApi, (api) => ({ until }: { until: string }) =>
    api.get("/forecast", Schema.Array(AccountForecast), { until }).pipe(Effect.orDie)))
}

export class LoadLoans extends Query.Service<LoadLoans>()("app/Loans", {
  args: { refresh: Schema.Number },
  success: Schema.Array(Loan),
  staleTime: "30 seconds"
}) {
  static readonly layer = this.toLayer(Effect.map(makeApi, (api) => () =>
    api.get("/loans", Schema.Array(Loan)).pipe(Effect.orDie)))
}

export class LoadTrialBalance extends Query.Service<LoadTrialBalance>()("app/TrialBalance", {
  args: { refresh: Schema.Number },
  success: TrialBalance,
  staleTime: "5 seconds"
}) {
  static readonly layer = this.toLayer(Effect.map(makeApi, (api) => () =>
    api.get("/trial-balance", TrialBalance).pipe(Effect.orDie)))
}
