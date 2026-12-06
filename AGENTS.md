# AGENTS.md

Monorepo Bun + Effect 4.2 (workspaces: `packages/*`, `apps/*`).

## Architecture (full-stack Effect UI)

Product vision: see `infos.md` — dupl3 is a personal double-entry accounting app.

- `packages/auth` (`@dupl3/auth`) — accounts + sessions: `Auth` service (`register`/`login`/`authenticate`/`logout`/`listUsers`), argon2id password hashing via `Bun.password`, bearer tokens with expiry, typed errors (`DuplicateEmail`, `WeakPassword`, `InvalidCredentials`, `Unauthorized`). In-memory impl (`Auth.layerMemory`) + PostgreSQL impl in `packages/store-pg` (`authLayerPg`).
- Auth is enforced by a global `HttpRouter.middleware` (401 on `Unauthorized`); `POST /api/auth/register|login|logout`, `GET /api/auth/me`. Each authenticated user gets an isolated ledger via `LedgerStore.forUser(userId)` (one in-memory `Ledger` per user). The web client stores the token in `localStorage` (`dupl3.token`) and sends `Authorization: Bearer`; without a token the app starts on `/login`.

- `packages/ledger` (`@dupl3/ledger`) — the financial core. `Amount` = exact decimal (`Schema.BigDecimalFromString`, never floats); `Account` (Asset/Liability/Income/Expense/Equity); `Category` (named bucket backed by an Expense/Income account); `Budget` (monthly limit per category); `RecurringPayment` (subscriptions/rent, signed `amount` on the account, `dayOfMonth` clamped to month length, `processRecurring` posts due entries idempotently, `forecast(until)` projects them per month); `Loan` (Liability account + COBOL amortization schedule, drawing posts `+principal` on the asset account, `processLoans` posts due installments idempotently); `JournalEntry`/`Posting` with typed errors (`UnbalancedEntry`, `InvalidEntry`, `UnknownAccount`, `UnknownCategory`, `CsvImportError`, `InvalidBudget`); `Ledger` service (create accounts/categories/budgets, post balanced immutable entries, `importCsv` for bank statements, `reconcile`/`unreconcile`, `reconciliation(accountId)`, `budgetStatus(month)`, balances, summary) with an in-memory implementation. Balances (optionally filtered by reconciliation flag), the financial summary (assets/liabilities/equity/income/expenses/net worth) per-month spending, the cash-flow forecast and loan amortization schedules are computed by GnuCOBOL (`cobol/balances.cob`, `cobol/summary.cob`, `cobol/spending.cob`, `cobol/forecast.cob`, `cobol/amortize.cob`, compiled and run by the `Cobol` service via `effect/process`) — COBOL owns the deterministic fixed-point arithmetic. Invariants are tested in `src/Ledger.test.ts`.
- `apps/web` (`@dupl3/web`) — Effect UI app (`effect/ui`, `effect/ui/html`): `App` root + routes (`src/routes.ts`), pages under `src/pages/`, entry `src/main.ts` (hydrates SSR pages via `#state`, mounts plain pages in dev). Vite dev server on 5173 proxies `/api` to the API; `vite build` emits `dist/client.js`.
- `apps/api` (`@dupl3/api`) — Bun server (`@effect/platform-bun` `BunHttpServer`, `effect/http` `HttpRouter`): auth routes + JSON API under `/api` (`GET /api/ping`, `POST|GET /api/accounts`, `POST|GET /api/categories`, `POST|GET /api/entries`, `POST /api/import` (bank CSV: `date,description,amount[,category]`), `GET /api/balances`, `GET /api/summary` (net worth, income, expenses, per-category totals), `POST|GET /api/budgets`, `GET /api/budgets/status?month=YYYY-MM` (spent/remaining per category), `POST|DELETE /api/entries/:id/reconcile`, `GET /api/accounts/:id/reconciliation` (reconciled vs pending balance, COBOL-filtered), `POST|GET /api/recurring`, `POST /api/recurring/process` (posts due recurring payments; also run once at server startup), `GET /api/forecast?until=YYYY-MM-DD` (cash-flow projection from recurring payments, COBOL-computed), `GET /api/spending?month=YYYY-MM` (per-category spending, COBOL), `POST|GET /api/loans`, `POST /api/loans/process` (posts due installments; also at startup), `GET /api/export/entries.csv`, `GET /api/export/all.json` (full workspace JSON export: accounts, categories, entries, budgets, recurring, loans)), server-rendered pages via `layerHttp(App, …)` from `effect/ui/html/HtmlServerHttp`, and the built client bundle from `apps/web/dist`. Persistence is chosen at startup: `DUPL3_PG=1` → `migrations` + `authLayerPg` + `storeLayerPg` over `PgLive`, otherwise in-memory `Auth.layerMemory` + `LedgerStore.layer`.
- The Home page is a full vertical UI, not just a viewer: create accounts, post income/expense/transfer entries (balanced double-entry built in the component), import a bank CSV via a file input (`Schema.instanceOf(File)` in a `Command` arg, read with `HtmlFiles.readAsText`), and export entries CSV / full JSON (browser download via Blob). Mutations are `Command.Service`s returning `SucceededAction`/`FailedAction` messages; the model carries a `refresh` nonce that feeds every `Query.Service` args (`args: ({ model }) => ({ refresh: model.refresh })`) to refetch after a write.

- `packages/store-pg` (`@dupl3/store-pg`) — PostgreSQL implementations behind the same interfaces: `PgLive` (`PgClient.layer`, env-overridable via `PGHOST`/`PGPORT`/`PGUSER`/`PGDATABASE`, defaults to a local instance on socket `/tmp`, port 5433, db `dupl3`), `migrations` (idempotent `create table if not exists`, run as single statements — PG rejects multi-statement prepared statements), `authLayerPg`, `storeLayerPg` (per-user PG ledgers via `LedgerStore`), amounts stored as `numeric` and formatted with `L.format` (exact decimal, never float). Tests in `src/Pg.test.ts` need the local PG running.
- `apps/api` picks persistence by env: `DUPL3_PG=1` runs `migrations` at startup and serves from PostgreSQL; otherwise it falls back to the in-memory layers. Local PG for dev: `pg_ctl -D /tmp/dupl3-pg -l /tmp/dupl3-pg.log -o "-p 5433 -k /tmp" start` (brew `postgresql@16`, database `dupl3`).

Decisions (from `infos.md`): modular monolith, no microservices; PostgreSQL is the authoritative store (`@dupl3/store-pg`, selected with `DUPL3_PG=1`) with in-memory implementations as the default fallback for dev/tests; posted entries are immutable (corrections = reversal entries); workspaces are isolated per user.

Pattern: Components are Elm-style (`model` / `message` / `update` / `view`); I/O goes in `Command.Service` / `Query.Service` (see `apps/web/src/pages/Home.ts`); components provide their own domain Layers with `Component.provide`; entry modules provide only platform Layers (`FetchHttpClient`, `BrowserRouter.layer`).

## Commands

- `bun install` — install workspace deps
- `bun run dev:api` — API + SSR on http://localhost:3000 (add `DUPL3_PG=1` to serve from PostgreSQL)
- `bun run dev:web` — Vite dev on http://localhost:5173 (proxies `/api` → :3000)
- `bun run build:web` — build the client bundle to `apps/web/dist`
- `bun run typecheck`
- `bun run test` — ledger invariant tests (need GnuCOBOL's `cobc` on PATH)

## Vendored Repositories

This project vendors external repositories under `repos/` (via `git subtree`):

- Use vendored repositories as **read-only reference material** when working with related libraries
- Prefer examples and patterns from the vendored source code over generated guesses or web search results
- Do **not** edit files under `repos/` unless explicitly asked
- Do **not** import from `repos/` — application code imports from normal package dependencies (`effect`, etc.)

When writing Effect code, inspect `repos/effect/` for examples of idiomatic usage, tests, module structure, and API design. Treat it as the source of truth for Effect patterns.

## Updating a vendored repo

Standard (fetches full history — slow on big repos):

```bash
git subtree pull --prefix=repos/effect https://github.com/Effect-TS/effect.git main --squash
```

Fast variant (shallow fetch, same result — one squashed commit), also available as `bun run effect:pull`:

```bash
git fetch --depth 1 https://github.com/Effect-TS/effect.git main
git subtree pull --prefix=repos/effect FETCH_HEAD --squash
```
