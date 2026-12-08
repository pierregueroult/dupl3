import { Auth, Unauthorized } from "@dupl3/auth"
import { LedgerRegistry } from "@dupl3/ledger"
import { Effect } from "effect"
import { HttpServerRequest } from "effect/http"

const BEARER = /^Bearer (\S+)$/

export const bearerToken = Effect.map(HttpServerRequest.HttpServerRequest, (req) =>
  BEARER.exec(req.headers["authorization"] ?? "")?.[1])

export const currentUser = Effect.gen(function*() {
  const token = yield* bearerToken
  if (token === undefined) return yield* new Unauthorized({ reason: "missing bearer token" })
  return yield* (yield* Auth).authenticate(token)
})

// The authenticated user's own ledger (workspace).
export const currentLedger = Effect.gen(function*() {
  const user = yield* currentUser
  return yield* (yield* LedgerRegistry).forUser(user.id)
})
