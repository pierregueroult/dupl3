import {
  AccountForecast,
  Budget,
  BudgetStatus,
  CategoryRule,
  IsoDay,
  CategoryTotal,
  LedgerSummary,
  Loan,
  NewBudget,
  NewCategoryRule,
  NewLoan,
  NewRecurringPayment,
  PostedEntries,
  RecurringPayment,
  TrialBalance,
  parseIsoDay
} from "@dupl3/ledger"
import { Effect, Schema } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import { currentLedger } from "../session.ts"

// Forecasts reach at most this far: the projection is one COBOL table row
// per account and month.
const MAX_FORECAST_DAYS = 5 * 366
const DEFAULT_FORECAST_DAYS = 180
const DAY_MS = 24 * 3600 * 1000

const Month = Schema.String.check(Schema.isPattern(/^\d{4}-(0[1-9]|1[0-2])$/))

const monthParam = HttpRouter.schemaParams(Schema.Struct({ month: Schema.optional(Month) }))
const untilParam = HttpRouter.schemaParams(Schema.Struct({ until: Schema.optional(IsoDay) }))
const currentMonth = () => new Date().toISOString().slice(0, 7)

const postedJson = HttpServerResponse.schemaJson(PostedEntries)

const idParam = HttpRouter.schemaPathParams(Schema.Struct({ id: Schema.String }))

const badRequest = (reason: string) => HttpServerResponse.text(reason, { status: 400 })

export const PlanningRoutes = HttpRouter.addAll([
  HttpRouter.route("GET", "/api/summary", Effect.gen(function*() {
    return yield* HttpServerResponse.schemaJson(LedgerSummary)(yield* (yield* currentLedger).summary)
  })),
  HttpRouter.route("GET", "/api/trial-balance", Effect.gen(function*() {
    return yield* HttpServerResponse.schemaJson(TrialBalance)(yield* (yield* currentLedger).trialBalance)
  })),
  HttpRouter.route("GET", "/api/spending", Effect.gen(function*() {
    const ledger = yield* currentLedger
    const { month } = yield* monthParam
    return yield* HttpServerResponse.schemaJson(Schema.Array(CategoryTotal))(
      yield* ledger.spendingByCategory(month ?? currentMonth())
    )
  })),
  HttpRouter.route("GET", "/api/budgets", Effect.gen(function*() {
    return yield* HttpServerResponse.schemaJson(Schema.Array(Budget))(yield* (yield* currentLedger).listBudgets)
  })),
  HttpRouter.route("POST", "/api/budgets", Effect.gen(function*() {
    const ledger = yield* currentLedger
    const input = yield* HttpServerRequest.schemaBodyJson(NewBudget)
    return yield* HttpServerResponse.schemaJson(Budget)(yield* ledger.setBudget(input))
  })),
  HttpRouter.route("DELETE", "/api/budgets/:id", Effect.gen(function*() {
    const ledger = yield* currentLedger
    yield* ledger.removeBudget((yield* idParam).id)
    return HttpServerResponse.empty({ status: 204 })
  })),
  HttpRouter.route("GET", "/api/rules", Effect.gen(function*() {
    return yield* HttpServerResponse.schemaJson(Schema.Array(CategoryRule))(yield* (yield* currentLedger).listRules)
  })),
  HttpRouter.route("POST", "/api/rules", Effect.gen(function*() {
    const ledger = yield* currentLedger
    const input = yield* HttpServerRequest.schemaBodyJson(NewCategoryRule)
    return yield* HttpServerResponse.schemaJson(CategoryRule)(yield* ledger.setRule(input))
  })),
  HttpRouter.route("DELETE", "/api/rules/:id", Effect.gen(function*() {
    const ledger = yield* currentLedger
    yield* ledger.removeRule((yield* idParam).id)
    return HttpServerResponse.empty({ status: 204 })
  })),
  HttpRouter.route("GET", "/api/budgets/status", Effect.gen(function*() {
    const ledger = yield* currentLedger
    const { month } = yield* monthParam
    return yield* HttpServerResponse.schemaJson(Schema.Array(BudgetStatus))(
      yield* ledger.budgetStatus(month ?? currentMonth())
    )
  })),
  HttpRouter.route("GET", "/api/recurring", Effect.gen(function*() {
    return yield* HttpServerResponse.schemaJson(Schema.Array(RecurringPayment))(
      yield* (yield* currentLedger).listRecurring
    )
  })),
  HttpRouter.route("POST", "/api/recurring", Effect.gen(function*() {
    const ledger = yield* currentLedger
    const input = yield* HttpServerRequest.schemaBodyJson(NewRecurringPayment)
    return yield* HttpServerResponse.schemaJson(RecurringPayment)(yield* ledger.addRecurring(input), { status: 201 })
  })),
  // Stops future occurrences; the entries already posted stay.
  HttpRouter.route("DELETE", "/api/recurring/:id", Effect.gen(function*() {
    const ledger = yield* currentLedger
    yield* ledger.removeRecurring((yield* idParam).id)
    return HttpServerResponse.empty({ status: 204 })
  })),
  HttpRouter.route("POST", "/api/recurring/process", Effect.gen(function*() {
    return yield* postedJson(yield* (yield* currentLedger).processRecurring())
  })),
  HttpRouter.route("GET", "/api/forecast", Effect.gen(function*() {
    const ledger = yield* currentLedger
    const { until } = yield* untilParam
    const now = Date.now()
    const untilDate = until !== undefined ? parseIsoDay(until) : new Date(now + DEFAULT_FORECAST_DAYS * DAY_MS)
    if (untilDate === undefined || untilDate.getTime() > now + MAX_FORECAST_DAYS * DAY_MS) {
      return badRequest(`until must be a day at most ${MAX_FORECAST_DAYS} days ahead`)
    }
    return yield* HttpServerResponse.schemaJson(Schema.Array(AccountForecast))(yield* ledger.forecast(untilDate))
  })),
  HttpRouter.route("GET", "/api/loans", Effect.gen(function*() {
    return yield* HttpServerResponse.schemaJson(Schema.Array(Loan))(yield* (yield* currentLedger).listLoans)
  })),
  HttpRouter.route("POST", "/api/loans", Effect.gen(function*() {
    const ledger = yield* currentLedger
    const input = yield* HttpServerRequest.schemaBodyJson(NewLoan)
    return yield* HttpServerResponse.schemaJson(Loan)(yield* ledger.createLoan(input), { status: 201 })
  })),
  HttpRouter.route("POST", "/api/loans/process", Effect.gen(function*() {
    return yield* postedJson(yield* (yield* currentLedger).processLoans())
  }))
])
