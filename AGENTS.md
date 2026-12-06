# AGENTS.md

Monorepo Bun + Effect 4.2 (workspaces: `packages/*`, `apps/*`).

## Architecture (full-stack Effect UI)

- `packages/domain` (`@dupl3/domain`) — shared schemas (`Note`), typed errors, and the `Notes` service with two implementations: `layerHttp` (client, calls `/api` through an `HttpClient`) and `layerMemory` (server store).
- `apps/web` (`@dupl3/web`) — Effect UI app (`effect/ui`, `effect/ui/html`): `App` root + routes (`src/routes.ts`), pages under `src/pages/`, entry `src/main.ts` (hydrates SSR pages via `#state`, mounts plain pages in dev). Vite dev server on 5173 proxies `/api` to the API; `vite build` emits `dist/client.js`.
- `apps/api` (`@dupl3/api`) — Bun server (`@effect/platform-bun` `BunHttpServer`, `effect/http` `HttpRouter`): JSON CRUD under `/api/notes`, server-rendered pages via `layerHttp(App, …)` from `effect/ui/html/HtmlServerHttp`, and the built client bundle from `apps/web/dist`.

Pattern: Components are Elm-style (`model` / `message` / `update` / `view`); I/O goes in `Command.Service` / `Query.Service` (see `apps/web/src/pages/NotesIndex.ts`); components provide their own domain Layers with `Component.provide`; entry modules provide only platform Layers (`FetchHttpClient`, `BrowserRouter.layer`).

## Commands

- `bun run dev:api` — API + SSR on http://localhost:3000
- `bun run dev:web` — Vite dev on http://localhost:5173 (proxies `/api` → :3000)
- `bun run build:web` — build the client bundle to `apps/web/dist`
- `bun run typecheck` / `bun run test`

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

## Commands

- `bun install` — install workspace deps
- `bun run typecheck` — typecheck all packages
- `bun test` — run tests
- `bun run --filter @dupl3/core dev` — run a package
