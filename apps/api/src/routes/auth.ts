import { Auth, Credentials, User } from "@dupl3/auth"
import { Effect, Schema } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import { bearerToken, currentUser } from "../session.ts"

const credentialsBody = HttpServerRequest.schemaBodyJson(Credentials)
const sessionJson = HttpServerResponse.schemaJson(Schema.Struct({ user: User, token: Schema.String }))

export const AuthRoutes = HttpRouter.addAll([
  HttpRouter.route("POST", "/api/auth/register", Effect.gen(function*() {
    const credentials = yield* credentialsBody
    return yield* sessionJson(yield* (yield* Auth).register(credentials))
  })),
  HttpRouter.route("POST", "/api/auth/login", Effect.gen(function*() {
    const credentials = yield* credentialsBody
    return yield* sessionJson(yield* (yield* Auth).login(credentials))
  })),
  HttpRouter.route("POST", "/api/auth/logout", Effect.gen(function*() {
    const token = yield* bearerToken
    if (token !== undefined) yield* (yield* Auth).logout(token)
    return HttpServerResponse.empty({ status: 204 })
  })),
  HttpRouter.route("GET", "/api/auth/me", Effect.flatMap(currentUser, HttpServerResponse.schemaJson(User)))
])
