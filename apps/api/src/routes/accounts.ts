import {
  Account,
  AccountBalance,
  Category,
  NewAccount,
  NewCategory,
  ReconciliationStatus,
  Workspace
} from "@dupl3/ledger"
import { Effect, Schema } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import { currentLedger } from "../session.ts"

const idParam = HttpRouter.schemaPathParams(Schema.Struct({ id: Schema.String }))

export const AccountRoutes = HttpRouter.addAll([
  HttpRouter.route("GET", "/api/workspace", Effect.gen(function*() {
    return yield* HttpServerResponse.schemaJson(Workspace)((yield* currentLedger).workspace)
  })),
  HttpRouter.route("GET", "/api/accounts", Effect.gen(function*() {
    return yield* HttpServerResponse.schemaJson(Schema.Array(Account))(yield* (yield* currentLedger).listAccounts)
  })),
  HttpRouter.route("POST", "/api/accounts", Effect.gen(function*() {
    const ledger = yield* currentLedger
    const input = yield* HttpServerRequest.schemaBodyJson(NewAccount)
    return yield* HttpServerResponse.schemaJson(Account)(yield* ledger.createAccount(input), { status: 201 })
  })),
  HttpRouter.route("GET", "/api/accounts/:id/reconciliation", Effect.gen(function*() {
    const ledger = yield* currentLedger
    const { id } = yield* idParam
    return yield* HttpServerResponse.schemaJson(ReconciliationStatus)(yield* ledger.reconciliation(id))
  })),
  HttpRouter.route("GET", "/api/balances", Effect.gen(function*() {
    return yield* HttpServerResponse.schemaJson(Schema.Array(AccountBalance))(yield* (yield* currentLedger).balances)
  })),
  HttpRouter.route("GET", "/api/categories", Effect.gen(function*() {
    return yield* HttpServerResponse.schemaJson(Schema.Array(Category))(yield* (yield* currentLedger).listCategories)
  })),
  HttpRouter.route("POST", "/api/categories", Effect.gen(function*() {
    const ledger = yield* currentLedger
    const input = yield* HttpServerRequest.schemaBodyJson(NewCategory)
    return yield* HttpServerResponse.schemaJson(Category)(yield* ledger.createCategory(input), { status: 201 })
  }))
])
