# AGENTS.md

Monorepo Bun + Effect (workspaces: `packages/*`, `apps/*`).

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
