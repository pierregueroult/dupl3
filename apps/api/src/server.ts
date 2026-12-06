import { Account, Amount, Budget, BudgetStatus, Category, EntryStatus, JournalEntry, LedgerStore, Loan, NewAccount, NewBudget, NewCategory, NewEntry, NewLoan, NewRecurringPayment, RecurringPayment, Workspace, format as formatAmount } from "@dupl3/ledger"
import { Auth, Credentials, Unauthorized, User } from "@dupl3/auth"
import { authLayerPg, migrations, PgLive, storeLayerPg } from "@dupl3/store-pg"
import { App, AppRoute } from "@dupl3/web"
import { BunHttpServer, BunRuntime, BunServices } from "@effect/platform-bun"
import { Effect, Layer, Path, Schema } from "effect"
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse
} from "effect/http"
import { HtmlServer } from "effect/ui/html"
import { layerHttp } from "effect/ui/html/HtmlServerHttp"

const port = Number(process.env.PORT ?? 3000)

const Pong = Schema.Struct({ message: Schema.String })
const pongJson = HttpServerResponse.schemaJson(Pong)

const PingApi = HttpRouter.addAll([
  HttpRouter.route("GET", "/api/ping", pongJson({ message: "pong" }))
])

const accountJson = HttpServerResponse.schemaJson(Account)
const accountsJson = HttpServerResponse.schemaJson(Schema.Array(Account))
const entryJson = HttpServerResponse.schemaJson(JournalEntry)
const entriesJson = HttpServerResponse.schemaJson(Schema.Array(EntryStatus))
const ReconciliationSchema = Schema.Struct({
  accountId: Schema.String,
  reconciledBalance: Amount,
  pendingBalance: Amount,
  pendingCount: Schema.Number
})
const reconciliationJson = HttpServerResponse.schemaJson(ReconciliationSchema)
const recurringJson = HttpServerResponse.schemaJson(RecurringPayment)
const recurringListJson = HttpServerResponse.schemaJson(Schema.Array(RecurringPayment))
const newRecurringBody = HttpServerRequest.schemaBodyJson(NewRecurringPayment)
const recurringResultJson = HttpServerResponse.schemaJson(Schema.Struct({
  processed: Schema.Number,
  entries: Schema.Array(JournalEntry)
}))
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
const forecastJson = HttpServerResponse.schemaJson(ForecastSchema)
const untilParam = HttpRouter.schemaParams(Schema.Struct({
  until: Schema.optional(Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/)))
}))
const loanJson = HttpServerResponse.schemaJson(Loan)
const loansJson = HttpServerResponse.schemaJson(Schema.Array(Loan))
const newLoanBody = HttpServerRequest.schemaBodyJson(NewLoan)
const SpendingSchema = Schema.Array(Schema.Struct({
  categoryId: Schema.String,
  name: Schema.String,
  total: Amount
}))
const spendingJson = HttpServerResponse.schemaJson(SpendingSchema)
const entryIdParam = HttpRouter.schemaPathParams(Schema.Struct({ id: Schema.String }))

// --- Auth -------------------------------------------------------------------

const currentUser = Effect.gen(function*() {
  const req = yield* HttpServerRequest.HttpServerRequest
  const auth = yield* Auth
  const header = req.headers["authorization"]
  if (header === undefined || !header.startsWith("Bearer ")) {
    return yield* new Unauthorized({ reason: "missing bearer token" })
  }
  return yield* auth.authenticate(header.slice("Bearer ".length))
})

// The authenticated user's isolated ledger (workspace).
const ledgerFor = Effect.gen(function*() {
  const user = yield* currentUser
  const store = yield* LedgerStore
  return yield* store.forUser(user.id)
})

// Every route answers 401 on Unauthorized.
const AuthMiddleware = HttpRouter.middleware<{ handles: Unauthorized }>()(
  Effect.succeed((effect) =>
    effect.pipe(
      Effect.catchTag("Unauthorized", (e) =>
        Effect.succeed(HttpServerResponse.text(e.reason, { status: 401 })))
    )
  ),
  { global: true }
)

const authResultJson = HttpServerResponse.schemaJson(Schema.Struct({
  user: User,
  token: Schema.String
}))
const userJson = HttpServerResponse.schemaJson(User)
const credentialsBody = HttpServerRequest.schemaBodyJson(Credentials)

const AuthApi = HttpRouter.addAll([
  HttpRouter.route("POST", "/api/auth/register", Effect.gen(function*() {
    const auth = yield* Auth
    const result = yield* auth.register(yield* credentialsBody)
    return yield* authResultJson(result)
  }).pipe(
    Effect.catchTags({
      DuplicateEmail: (e) =>
        Effect.succeed(HttpServerResponse.text(`email already registered: ${e.email}`, { status: 409 })),
      WeakPassword: (e) => Effect.succeed(HttpServerResponse.text(e.reason, { status: 422 }))
    })
  )),
  HttpRouter.route("POST", "/api/auth/login", Effect.gen(function*() {
    const auth = yield* Auth
    const result = yield* auth.login(yield* credentialsBody)
    return yield* authResultJson(result)
  }).pipe(
    Effect.catchTag("InvalidCredentials", (e) =>
      Effect.succeed(HttpServerResponse.text(e.reason, { status: 401 })))
  )),
  HttpRouter.route("POST", "/api/auth/logout", Effect.gen(function*() {
    const auth = yield* Auth
    const req = yield* HttpServerRequest.HttpServerRequest
    const header = req.headers["authorization"] ?? ""
    yield* auth.logout(header.replace(/^Bearer /, ""))
    return HttpServerResponse.empty({ status: 204 })
  })),
  HttpRouter.route("GET", "/api/auth/me", Effect.gen(function*() {
    return yield* userJson(yield* currentUser)
  }))
])
const newAccountBody = HttpServerRequest.schemaBodyJson(NewAccount)
const newEntryBody = HttpServerRequest.schemaBodyJson(NewEntry)
const Balance = Schema.Struct({ accountId: Schema.String, balance: Amount })
const balancesJson = HttpServerResponse.schemaJson(Schema.Array(Balance))
const categoryJson = HttpServerResponse.schemaJson(Category)
const categoriesJson = HttpServerResponse.schemaJson(Schema.Array(Category))
const newCategoryBody = HttpServerRequest.schemaBodyJson(NewCategory)
const importBody = HttpServerRequest.schemaBodyJson(Schema.Struct({
  accountId: Schema.String,
  csv: Schema.String
}))
const importResultJson = HttpServerResponse.schemaJson(Schema.Struct({
  imported: Schema.Number,
  entries: Schema.Array(JournalEntry)
}))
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
const summaryJson = HttpServerResponse.schemaJson(SummarySchema)
const budgetJson = HttpServerResponse.schemaJson(Budget)
const budgetsJson = HttpServerResponse.schemaJson(Schema.Array(Budget))
const budgetStatusJson = HttpServerResponse.schemaJson(Schema.Array(BudgetStatus))
const newBudgetBody = HttpServerRequest.schemaBodyJson(NewBudget)
const monthParam = HttpRouter.schemaParams(Schema.Struct({
  month: Schema.optional(Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}$/)))
}))

const csvCell = (value: string) =>
  /[",\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value

const entriesCsv = (entries: ReadonlyArray<JournalEntry>): string => {
  const header = "entryId,date,description,categoryId,accountId,amount"
  const lines = entries.flatMap((entry) =>
    entry.postings.map((posting) =>
      [
        entry.id,
        entry.date.toISOString().slice(0, 10),
        entry.description,
        entry.categoryId ?? "",
        posting.accountId,
        formatAmount(posting.amount)
      ].map(csvCell).join(",")
    )
  )
  return [header, ...lines].join("\n") + "\n"
}

const LedgerApi = HttpRouter.addAll([
  HttpRouter.route("POST", "/api/accounts", Effect.gen(function*() {
    const ledger = yield* ledgerFor
    return yield* accountJson(yield* ledger.createAccount(yield* newAccountBody))
  })),
  HttpRouter.route("GET", "/api/accounts", Effect.gen(function*() {
    const ledger = yield* ledgerFor
    return yield* accountsJson(yield* ledger.listAccounts)
  })),
  HttpRouter.route("POST", "/api/entries", Effect.gen(function*() {
    const ledger = yield* ledgerFor
    return yield* entryJson(yield* ledger.post(yield* newEntryBody))
  }).pipe(
    Effect.catchTags({
      UnbalancedEntry: (e) =>
        Effect.succeed(HttpServerResponse.text(`unbalanced entry, difference: ${e.difference}`, { status: 422 })),
      InvalidEntry: (e) => Effect.succeed(HttpServerResponse.text(e.reason, { status: 422 })),
      UnknownAccount: () => Effect.succeed(HttpServerResponse.empty({ status: 404 })),
      UnknownCategory: () => Effect.succeed(HttpServerResponse.empty({ status: 404 })),
      CobolError: (e) => Effect.succeed(HttpServerResponse.text(e.reason, { status: 500 }))
    })
  )),
  HttpRouter.route("GET", "/api/entries", Effect.gen(function*() {
    const ledger = yield* ledgerFor
    return yield* entriesJson(yield* ledger.listEntries)
  })),
  HttpRouter.route("POST", "/api/entries/:id/reconcile", Effect.gen(function*() {
    const ledger = yield* ledgerFor
    const { id } = yield* entryIdParam
    yield* ledger.reconcile(id)
    return HttpServerResponse.empty({ status: 204 })
  }).pipe(
    Effect.catchTag("UnknownEntry", () => Effect.succeed(HttpServerResponse.empty({ status: 404 })))
  )),
  HttpRouter.route("DELETE", "/api/entries/:id/reconcile", Effect.gen(function*() {
    const ledger = yield* ledgerFor
    const { id } = yield* entryIdParam
    yield* ledger.unreconcile(id)
    return HttpServerResponse.empty({ status: 204 })
  }).pipe(
    Effect.catchTag("UnknownEntry", () => Effect.succeed(HttpServerResponse.empty({ status: 404 })))
  )),
  // Reverse a posted entry: the original stays intact, a new entry with
  // negated postings is posted. Idempotent per original entry.
  HttpRouter.route("POST", "/api/entries/:id/reverse", Effect.gen(function*() {
    const ledger = yield* ledgerFor
    const { id } = yield* entryIdParam
    return yield* entryJson(yield* ledger.reverse(id))
  }).pipe(
    Effect.catchTags({
      UnknownEntry: () => Effect.succeed(HttpServerResponse.empty({ status: 404 })),
      UnbalancedEntry: (e) =>
        Effect.succeed(HttpServerResponse.text(`unbalanced entry, difference: ${e.difference}`, { status: 422 })),
      InvalidEntry: (e) => Effect.succeed(HttpServerResponse.text(e.reason, { status: 422 })),
      UnknownAccount: () => Effect.succeed(HttpServerResponse.empty({ status: 404 })),
      UnknownCategory: () => Effect.succeed(HttpServerResponse.empty({ status: 404 })),
      CobolError: (e) => Effect.succeed(HttpServerResponse.text(e.reason, { status: 500 }))
    })
  )),
  HttpRouter.route("GET", "/api/workspace", Effect.gen(function*() {
    const ledger = yield* ledgerFor
    return yield* HttpServerResponse.schemaJson(Workspace)(ledger.workspace)
  })),
  HttpRouter.route("GET", "/api/accounts/:id/reconciliation", Effect.gen(function*() {
    const ledger = yield* ledgerFor
    const { id } = yield* entryIdParam
    return yield* reconciliationJson(yield* ledger.reconciliation(id))
  }).pipe(
    Effect.catchTag("CobolError", (e) =>
      Effect.succeed(HttpServerResponse.text(e.reason, { status: 500 })))
  )),
  HttpRouter.route("GET", "/api/balances", Effect.gen(function*() {
    const ledger = yield* ledgerFor
    return yield* balancesJson(yield* ledger.balances)
  }).pipe(
    Effect.catchTag("CobolError", (e) =>
      Effect.succeed(HttpServerResponse.text(e.reason, { status: 500 })))
  )),
  HttpRouter.route("POST", "/api/categories", Effect.gen(function*() {
    const ledger = yield* ledgerFor
    return yield* categoryJson(yield* ledger.createCategory(yield* newCategoryBody))
  }).pipe(
    Effect.catchTag("DuplicateCategory", (e) =>
      Effect.succeed(HttpServerResponse.text(`category already exists: ${e.name}`, { status: 409 })))
  )),
  HttpRouter.route("GET", "/api/categories", Effect.gen(function*() {
    const ledger = yield* ledgerFor
    return yield* categoriesJson(yield* ledger.listCategories)
  })),
  HttpRouter.route("POST", "/api/import", Effect.gen(function*() {
    const ledger = yield* ledgerFor
    const body = yield* importBody
    return yield* importResultJson(yield* ledger.importCsv(body))
  }).pipe(
    Effect.catchTags({
      CsvImportError: (e) =>
        Effect.succeed(HttpServerResponse.text(`line ${e.line}: ${e.reason}`, { status: 422 })),
      UnknownAccount: () => Effect.succeed(HttpServerResponse.empty({ status: 404 })),
      DuplicateCategory: () => Effect.succeed(HttpServerResponse.empty({ status: 409 })),
      CobolError: (e) => Effect.succeed(HttpServerResponse.text(e.reason, { status: 500 }))
    })
  )),
  HttpRouter.route("GET", "/api/summary", Effect.gen(function*() {
    const ledger = yield* ledgerFor
    return yield* summaryJson(yield* ledger.summary)
  }).pipe(
    Effect.catchTag("CobolError", (e) =>
      Effect.succeed(HttpServerResponse.text(e.reason, { status: 500 })))
  )),
  HttpRouter.route("POST", "/api/budgets", Effect.gen(function*() {
    const ledger = yield* ledgerFor
    return yield* budgetJson(yield* ledger.setBudget(yield* newBudgetBody))
  }).pipe(
    Effect.catchTags({
      UnknownCategory: () => Effect.succeed(HttpServerResponse.empty({ status: 404 })),
      InvalidBudget: (e) => Effect.succeed(HttpServerResponse.text(e.reason, { status: 422 }))
    })
  )),
  HttpRouter.route("GET", "/api/budgets", Effect.gen(function*() {
    const ledger = yield* ledgerFor
    return yield* budgetsJson(yield* ledger.listBudgets)
  })),
  HttpRouter.route("GET", "/api/budgets/status", Effect.gen(function*() {
    const ledger = yield* ledgerFor
    const { month } = yield* monthParam
    const m = month ?? new Date().toISOString().slice(0, 7)
    return yield* budgetStatusJson(yield* ledger.budgetStatus(m))
  }).pipe(
    Effect.catchTag("CobolError", (e) =>
      Effect.succeed(HttpServerResponse.text(e.reason, { status: 500 })))
  )),
  HttpRouter.route("POST", "/api/recurring", Effect.gen(function*() {
    const ledger = yield* ledgerFor
    return yield* recurringJson(yield* ledger.addRecurring(yield* newRecurringBody))
  }).pipe(
    Effect.catchTags({
      UnknownAccount: () => Effect.succeed(HttpServerResponse.empty({ status: 404 })),
      UnknownCategory: () => Effect.succeed(HttpServerResponse.empty({ status: 404 })),
      InvalidRecurring: (e) => Effect.succeed(HttpServerResponse.text(e.reason, { status: 422 }))
    })
  )),
  HttpRouter.route("GET", "/api/recurring", Effect.gen(function*() {
    const ledger = yield* ledgerFor
    return yield* recurringListJson(yield* ledger.listRecurring)
  })),
  HttpRouter.route("POST", "/api/recurring/process", Effect.gen(function*() {
    const ledger = yield* ledgerFor
    return yield* recurringResultJson(yield* ledger.processRecurring())
  }).pipe(
    Effect.catchTags({
      UnbalancedEntry: () => Effect.succeed(HttpServerResponse.text("unbalanced", { status: 500 })),
      InvalidEntry: () => Effect.succeed(HttpServerResponse.text("invalid", { status: 500 })),
      UnknownAccount: () => Effect.succeed(HttpServerResponse.empty({ status: 404 })),
      UnknownCategory: () => Effect.succeed(HttpServerResponse.empty({ status: 404 })),
      CobolError: (e) => Effect.succeed(HttpServerResponse.text(e.reason, { status: 500 }))
    })
  )),
  HttpRouter.route("GET", "/api/forecast", Effect.gen(function*() {
    const ledger = yield* ledgerFor
    const { until } = yield* untilParam
    const untilDate = until !== undefined
      ? new Date(`${until}T00:00:00.000Z`)
      : new Date(Date.now() + 180 * 24 * 3600 * 1000)
    return yield* forecastJson(yield* ledger.forecast(untilDate))
  }).pipe(
    Effect.catchTag("CobolError", (e) =>
      Effect.succeed(HttpServerResponse.text(e.reason, { status: 500 })))
  )),
  HttpRouter.route("POST", "/api/loans", Effect.gen(function*() {
    const ledger = yield* ledgerFor
    return yield* loanJson(yield* ledger.createLoan(yield* newLoanBody))
  }).pipe(
    Effect.catchTags({
      UnknownAccount: () => Effect.succeed(HttpServerResponse.empty({ status: 404 })),
      InvalidLoan: (e) => Effect.succeed(HttpServerResponse.text(e.reason, { status: 422 })),
      DuplicateCategory: () => Effect.succeed(HttpServerResponse.empty({ status: 409 })),
      CobolError: (e) => Effect.succeed(HttpServerResponse.text(e.reason, { status: 500 }))
    })
  )),
  HttpRouter.route("GET", "/api/loans", Effect.gen(function*() {
    const ledger = yield* ledgerFor
    return yield* loansJson(yield* ledger.listLoans)
  })),
  HttpRouter.route("POST", "/api/loans/process", Effect.gen(function*() {
    const ledger = yield* ledgerFor
    return yield* recurringResultJson(yield* ledger.processLoans())
  }).pipe(
    Effect.catchTags({
      UnbalancedEntry: () => Effect.succeed(HttpServerResponse.text("unbalanced", { status: 500 })),
      InvalidEntry: () => Effect.succeed(HttpServerResponse.text("invalid", { status: 500 })),
      UnknownAccount: () => Effect.succeed(HttpServerResponse.empty({ status: 404 })),
      UnknownCategory: () => Effect.succeed(HttpServerResponse.empty({ status: 404 })),
      CobolError: (e) => Effect.succeed(HttpServerResponse.text(e.reason, { status: 500 }))
    })
  )),
  HttpRouter.route("GET", "/api/spending", Effect.gen(function*() {
    const ledger = yield* ledgerFor
    const { month } = yield* monthParam
    const m = month ?? new Date().toISOString().slice(0, 7)
    return yield* spendingJson(yield* ledger.spendingByCategory(m))
  }).pipe(
    Effect.catchTag("CobolError", (e) =>
      Effect.succeed(HttpServerResponse.text(e.reason, { status: 500 })))
  )),
  HttpRouter.route("GET", "/api/export/entries.csv", Effect.gen(function*() {
    const ledger = yield* ledgerFor
    const csv = entriesCsv(yield* ledger.listEntries)
    return HttpServerResponse.text(csv, {
      contentType: "text/csv; charset=utf-8",
      headers: { "content-disposition": "attachment; filename=\"entries.csv\"" }
    })
  })),
  // Full workspace export (accounts, categories, journal, budgets, recurring,
  // loans) as JSON — vendor-lock-in-free data portability.
  HttpRouter.route("GET", "/api/export/all.json", Effect.gen(function*() {
    const ledger = yield* ledgerFor
    const data = yield* Effect.all({
      accounts: ledger.listAccounts,
      categories: ledger.listCategories,
      entries: ledger.listEntries,
      budgets: ledger.listBudgets,
      recurring: ledger.listRecurring,
      loans: ledger.listLoans
    })
    const payload = {
      version: 1,
      exportedAt: new Date().toISOString(),
      accounts: Schema.encodeSync(Schema.Array(Account))(data.accounts),
      categories: Schema.encodeSync(Schema.Array(Category))(data.categories),
      entries: Schema.encodeSync(Schema.Array(EntryStatus))(data.entries),
      budgets: Schema.encodeSync(Schema.Array(Budget))(data.budgets),
      recurring: Schema.encodeSync(Schema.Array(RecurringPayment))(data.recurring),
      loans: Schema.encodeSync(Schema.Array(Loan))(data.loans)
    }
    return HttpServerResponse.text(JSON.stringify(payload, null, 2), {
      contentType: "application/json; charset=utf-8",
      headers: { "content-disposition": "attachment; filename=\"dupl3-export.json\"" }
    })
  }))
])

const distDir = new URL("../../web/dist", import.meta.url).pathname

const fileFromDist = (name: string) =>
  Effect.gen(function*() {
    const path = yield* Path.Path
    return yield* HttpServerResponse.file(path.join(distDir, name)).pipe(
      Effect.orElseSucceed(() => HttpServerResponse.empty({ status: 404 }))
    )
  })

const nameParam = HttpRouter.schemaPathParams(Schema.Struct({ name: Schema.String }))

const Static = HttpRouter.addAll([
  HttpRouter.route("GET", "/client.js", fileFromDist("client.js")),
  HttpRouter.route("GET", "/assets/:name", Effect.gen(function*() {
    const { name } = yield* nameParam
    return yield* fileFromDist(`assets/${name}`)
  }))
])

// The server renders pages without a URL of its own, so its API calls are
// pointed at its own address.
const ApiClient = Layer.effect(
  HttpClient.HttpClient,
  Effect.map(
    HttpClient.HttpClient,
    HttpClient.mapRequest(HttpClientRequest.prependUrl(`http://localhost:${port}`))
  )
).pipe(Layer.provide(FetchHttpClient.layer))

const Pages = layerHttp(App, {
  routes: AppRoute,
  budget: "300 millis",
  document: (page) =>
    `<!doctype html>
<html ${page.htmlAttributes}>
  <head><meta charset="utf-8">${page.head}</head>
  <body ${page.bodyAttributes}>
    <div id="app">${page.html}</div>
    <script type="application/json" id="state">${HtmlServer.serializeState(page.state)}</script>
    <script type="module" src="/client.js"></script>
  </body>
</html>`
}).pipe(Layer.provide(ApiClient))

// Post due recurring payments and loan installments for every user at startup.
const ProcessRecurring = Layer.effectDiscard(
  Effect.gen(function*() {
    const auth = yield* Auth
    const store = yield* LedgerStore
    for (const user of yield* auth.listUsers) {
      const ledger = yield* store.forUser(user.id)
      const result = yield* ledger.processRecurring().pipe(
        Effect.orElseSucceed(() => ({ processed: 0, entries: [] as const }))
      )
      const loans = yield* ledger.processLoans().pipe(
        Effect.orElseSucceed(() => ({ processed: 0, entries: [] as const }))
      )
      if (result.processed > 0 || loans.processed > 0) {
        yield* Effect.log(`startup [${user.email}]: posted ${result.processed} recurring, ${loans.processed} loan installment(s)`)
      }
    }
  })
)

// `layerHttp` adds a catch-all `GET *`; the API and static routes are more
// specific, so they win. With DUPL3_PG=1 the store is PostgreSQL (migrations
// run at startup); otherwise each user gets an in-memory ledger.
const usePg = process.env.DUPL3_PG === "1"

const Persistence = (usePg
  ? Layer.unwrap(Effect.gen(function*() {
      yield* migrations
      yield* Effect.log("PostgreSQL schema is up to date")
      return Layer.mergeAll(authLayerPg, storeLayerPg)
    })).pipe(Layer.provide(PgLive))
  : Layer.mergeAll(Auth.layerMemory, LedgerStore.layer)) as Layer.Layer<Auth | LedgerStore, any, never>

const Main = HttpRouter.serve(
  Layer.mergeAll(AuthMiddleware, PingApi, AuthApi, LedgerApi, Static, Pages)
).pipe(
  Layer.provide(Layer.provideMerge(ProcessRecurring, Persistence)),
  Layer.provide(BunHttpServer.layer({ hostname: "0.0.0.0", port })),
  Layer.provide(BunServices.layer)
)

Layer.launch(Main).pipe(BunRuntime.runMain)
