# AGENTS.md

Monorepo Bun + Effect 4.2 (workspaces: `packages/*`, `apps/*`).

## Architecture (full-stack Effect UI)

Product vision: see `infos.md` - dupl3 is a personal double-entry accounting app.

Layering: business rules live once, in services built over a storage port (`Ledger.make(repository)`, `Auth.make(repository)`); the memory and PostgreSQL implementations of the port only store data (atomic, idempotent writes) and never re-implement a rule. Storage failures are defects (`StoreError`), never typed errors.

- `packages/ledger` (`@dupl3/ledger`) - the financial core.
  - Values: `Amount` (exact decimal, `Schema.BigDecimalFromString` + scale <= 4 and |amount| < 10^12, matching COBOL `PIC S9(12)V9(4)`; never floats), `Label` (trimmed, non-empty, <= 200 chars, for every user-supplied name/description), `Day` (`parseIsoDay`/`IsoDay`/`CalendarDay`: strict `YYYY-MM-DD`, no roll-over of `2026-02-30`), `Currency` (`"EUR"` only for milestone 01).
  - Entities: `Workspace`, `Account` (Asset/Liability/Income/Expense/Equity), `Category` (backed by an Expense/Income account), `CategoryRule` (`Rule.ts`: "description contains pattern -> category", one rule per pattern compared without case or accents, the longest matching pattern wins, `ruleMatcher` shared with the web form), `Budget`, `RecurringPayment`, `Loan` (Liability account + COBOL amortization schedule), `JournalEntry`/`Posting`; typed errors per module. Report shapes (`AccountBalance`, `LedgerSummary`, `ReconciliationStatus`, `AccountForecast`, `PostedEntries`, ...) are in `Reports.ts`.
  - `LedgerRepository` (port) + `MemoryRepository` (one `Ref`, one `Ref.modify` per write). `Ledger` (service + `Ledger.make(repository)`, which composes one module per domain under `src/ledger/` over a shared `Core`: `Journal`, `Import`, `Schedules`, `Planning`, `Reporting`): entry validation (>= 2 postings, one posting per account, known accounts/category, then COBOL), immutable entries, idempotent `post` (idempotency key; the `import:`, `recurring:` and `loan:` prefixes of the ledger's own entries are refused from clients) and `reverse` (a loan's drawing and installments, recognized by their `loan:` keys, are never reversed: they follow the loan's stored schedule), all-or-nothing `importCsv` of a bank statement (at most 20000 rows; categories are created only once every row is valid; each row gets a deterministic idempotency key from account, date, amount, normalized label and rank among identical rows, so re-importing an overlapping statement, even concurrently, posts each row once and reports the skipped ones) and `previewImport`; a row's category is the statement's own category column, else the matching rule, else Uncategorized. `Statement.ts` reads statements: `detectFormat` (delimiter, `DD/MM/YYYY` or ISO dates, decimal comma, one signed amount or debit/credit columns, French or English headers, BOM) and `readStatement` with an explicit `StatementFormat`, `processRecurring`/`processLoans` validate every due occurrence in one COBOL run and post one entry per occurrence with a deterministic idempotency key (safe under concurrent runs), reconciliation, budgets, reports. `LedgerRegistry.forUser(userId)` hands out one ledger per user.
  - COBOL (`cobol/*.cob`, GnuCOBOL, run by the `Cobol` service via `effect/process`, 10 s timeout, unique temp input file per call, non-zero exit = typed `CobolError`) owns fixed-point arithmetic: entry validation (`validate.cob`, versioned `V2` input, any number of entries per run, so a CSV import is validated in one run), balances, summary, spending, forecast (recurring payments plus the loan installments not posted yet), trial balance (`trial.cob`) and amortization (constant monthly payments, the way French banks amortize; a loan keeps the schedule stored at its creation). COBOL never touches the database. `Reference.ts` holds independent TS implementations of every program; `Cobol.test.ts` cross-checks each of them on randomized inputs.
- `packages/auth` (`@dupl3/auth`) - `Auth` service over `AuthRepository` (`register`/`login`/`authenticate`/`logout`/`listUsers`): argon2id via `Bun.password`, 32-byte random bearer tokens stored only as SHA-256 hashes, expiring sessions (expired ones purged), same login timing for unknown emails. `Auth.layerMemory` for dev/tests.
- `packages/store-pg` (`@dupl3/store-pg`) - PostgreSQL implementations of both ports: `PgLedgerRepository` (`ledgerRegistryLayerPg`), `PgAuthRepository` (`authLayerPg`), `PgLive` (env `PGHOST`/`PGPORT`/`PGUSER`/`PGDATABASE`, defaults socket `/tmp`, port 5433, user `postgres`, db `dupl3`), `migrations` (idempotent, one statement per query). DB-level guards: immutability triggers on entries/postings, deferred balance check (`dupl3_check_entry`), workspace isolation triggers (`dupl3_workspace_refs`), unique indexes on idempotency key, reversal, category name and rule pattern (match key). Amounts are `numeric`, formatted with `Amount.format`. Tests run against a dedicated database (`DUPL3_TEST_PGDATABASE`, default `dupl3_test`; any name not ending in `_test` is refused) that is truncated between tests.
- `apps/api` (`@dupl3/api`) - Bun server (`BunHttpServer`, `effect/http` `HttpRouter`). `src/main.ts` (wiring, `PORT`, `HOST` default `127.0.0.1`, `DUPL3_PG=1` selects PostgreSQL), `errors.ts` (the only domain-error -> HTTP mapping, global middleware; schema errors -> 400 with the validation message; COBOL errors logged, generic 500), `session.ts` (bearer token -> user -> ledger), `routes/` (`auth`, `accounts`, `entries`, `planning`, `static`), `pages.ts` (SSR via `effect/ui/html/HtmlServerHttp`), `startup.ts` (posts due recurring payments and loan installments once at boot). Creation routes answer 201. JSON API under `/api`: auth (`register|login|logout|me`), `accounts`, `categories`, `entries` (+ `:id/reverse`, `:id/reconcile`), `workspace`, `import` (JSON `{accountId, csv, format?}`, format detected when absent; answers the count and the skipped rows) + `import/preview` (detected format, columns, first rows, already-imported count), `balances`, `summary`, `trial-balance` (debits/credits per account and in total, COBOL), `budgets` (+ `DELETE :id`, `status?month=`, expense categories only), `rules` (+ `DELETE :id`; setting a pattern again replaces its category), `accounts/:id/reconciliation`, `recurring` (+ `DELETE :id` stops future occurrences, `process`; money moves on a bank account or a debt), `forecast?until=` (<= 5 years), `spending?month=`, `loans` (+ `process`; paid into a bank account), `export/entries.csv` (formula-injection safe), `export/all.json`.
- `apps/web` (`@dupl3/web`) - Effect UI app (`effect/ui`, `effect/ui/html`): `App` (sidebar navigation + logout), routes in `src/routes.ts` (`/` overview dashboard, which shows three getting-started steps until there is a bank account with entries, `/accounts`, `/transactions` (journal, reconciliation, statement import with an adjustable preview), `/planning` tabs: `/planning` (categories and categorization rules), `/planning/budgets`, `/planning/recurring`, `/planning/loans`; the transaction form suggests the category a rule matches (`suggestCategory`, derived on each render) until the user picks one, `/login`), pages in `src/pages/`, the API client in `src/api.ts` (token in `localStorage` `dupl3.token`, a 401 clears it and goes to `/login`), queries in `src/queries.ts`, mutations in `src/commands.ts`, posting construction in `src/entryForm.ts` (users pick expense/income/transfer, never debits/credits). `src/view.ts` (`viewKit(h)`) holds the view pieces every page shares (page header, panel, field, select, table, empty/loading states, submit row); `src/feedback.ts` routes a command's answer (`answerIn(area)`) to the part of the page that asked, shown beside the form or above the table, never at the top of the page. Dashboard figures are derived in `src/dashboardData.ts` and formatted exactly in `src/money.ts` (never through floats, except chart geometry). Styling is Tailwind v4 (`@tailwindcss/vite`): `src/styles.css` holds the theme, which replaces Tailwind's palette with the app's own tokens (`canvas`, `surface`, `line`, `ink`, `muted`, `accent`, `gain`, `loss`, ...), and `src/ui.ts` the class lists shared by the pages; class names are written out in full so Tailwind finds them. Vite dev on 5173 proxies `/api` to the API; `vite build` emits content-hashed files under `dist/assets/` plus `dist/.vite/manifest.json`; the API reads the manifest at startup to link them from the server-rendered document and serves them with `Cache-Control: immutable` (one year). Every other answer gets `no-store` (`/api/*`, personal data) or `no-cache` (pages), set in the global middleware of `errors.ts`.

Pattern: components are Elm-style (`model` / `message` / `update` / `view`); I/O goes in `Command.Service` / `Query.Service`; a page model carries a `refresh` nonce fed to every query so writes refetch; components provide their own domain Layers with `Component.provide`; entry modules provide only platform Layers (`FetchHttpClient`, `BrowserRouter.layer`).

Decisions (from `infos.md`): modular monolith; PostgreSQL is the authoritative store, in-memory implementations are the dev/test fallback; posted entries are immutable (corrections = `reverse(entryId)`); duplicate submissions with the same idempotency key return the original entry; workspaces are isolated per user in the app and in the database.

## Commands

- `bun install` - install workspace deps
- `bun run dev:api` - API + SSR on http://localhost:3000 (add `DUPL3_PG=1` to serve from PostgreSQL)
- `bun run dev:web` - Vite dev on http://localhost:5173 (proxies `/api` -> :3000)
- `bun run build:web` - build the client bundle to `apps/web/dist`
- `bun run typecheck`
- `bun run test` - all tests (need GnuCOBOL's `cobc` on PATH; store-pg tests need the local PG on :5433 with a `dupl3_test` database): ledger invariants + acceptance scenario, COBOL-vs-TS consistency, PG constraints/atomicity/workspace isolation, web posting construction

## Vendored Repositories

This project vendors external repositories under `repos/` (via `git subtree`):

- Use vendored repositories as **read-only reference material** when working with related libraries
- Prefer examples and patterns from the vendored source code over generated guesses or web search results
- Do **not** edit files under `repos/` unless explicitly asked
- Do **not** import from `repos/` - application code imports from normal package dependencies (`effect`, etc.)

When writing Effect code, inspect `repos/effect/` for examples of idiomatic usage, tests, module structure, and API design. Treat it as the source of truth for Effect patterns.

## Updating a vendored repo

Standard (fetches full history - slow on big repos):

```bash
git subtree pull --prefix=repos/effect https://github.com/Effect-TS/effect.git main --squash
```

Fast variant (shallow fetch, same result - one squashed commit), also available as `bun run effect:pull`:

```bash
git fetch --depth 1 https://github.com/Effect-TS/effect.git main
git subtree pull --prefix=repos/effect FETCH_HEAD --squash
```
