import { Effect, Schema } from "effect"
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http"

export const TOKEN_KEY = "dupl3.token"

// Pages are also rendered on the server, where there is no localStorage and
// therefore no session: queries there run anonymously.
const storage = (): Storage | undefined => typeof localStorage === "undefined" ? undefined : localStorage

export const getToken = (): string | null => storage()?.getItem(TOKEN_KEY) ?? null
export const setToken = (token: string): void => storage()?.setItem(TOKEN_KEY, token)
export const clearToken = (): void => storage()?.removeItem(TOKEN_KEY)

// A failed API call, with the plain-text reason the server answered.
export class ApiFailure extends Schema.TaggedError<ApiFailure>()("ApiFailure", {
  status: Schema.Number,
  reason: Schema.String
}) {}

const toFailure = (error: unknown): ApiFailure =>
  error instanceof ApiFailure ? error : new ApiFailure({ status: 0, reason: "request failed" })

// A rejected session (expired, logged out elsewhere) sends the user back to
// the login page instead of leaving every panel on "couldn't load".
const endSession = Effect.sync(() => {
  clearToken()
  if (typeof window !== "undefined") window.location.assign("/login")
})

// The API client used by every query and command: base URL `/api`, the
// session token when there is one, non-2xx answers turned into ApiFailure.
export const makeApi = Effect.gen(function*() {
  const http = yield* HttpClient.HttpClient

  const execute = (request: HttpClientRequest.HttpClientRequest) =>
    Effect.gen(function*() {
      const token = getToken()
      const withAuth = token === null
        ? request
        : HttpClientRequest.setHeader(request, "authorization", `Bearer ${token}`)
      const response = yield* http.execute(HttpClientRequest.prependUrl(withAuth, "/api"))
      if (response.status === 401 && token !== null) yield* endSession
      if (response.status >= 400) {
        const text = yield* Effect.orElseSucceed(response.text, () => "")
        return yield* new ApiFailure({ status: response.status, reason: text.slice(0, 300) || `HTTP ${response.status}` })
      }
      return response
    }).pipe(Effect.mapError(toFailure))

  const decode = <A>(schema: Schema.Codec<A, unknown>) => (response: HttpClientResponse.HttpClientResponse) =>
    HttpClientResponse.schemaBodyJson(schema)(response).pipe(Effect.mapError(toFailure))

  return {
    get: <A>(path: string, schema: Schema.Codec<A, unknown>, urlParams?: Record<string, string>) =>
      Effect.flatMap(execute(HttpClientRequest.get(path, urlParams !== undefined ? { urlParams } : {})), decode(schema)),
    getText: (path: string) =>
      Effect.flatMap(execute(HttpClientRequest.get(path)), (response) => Effect.mapError(response.text, toFailure)),
    post: <A>(path: string, schema: Schema.Codec<A, unknown>, body?: unknown) =>
      Effect.flatMap(
        execute(body === undefined ? HttpClientRequest.post(path) : HttpClientRequest.bodyJsonUnsafe(HttpClientRequest.post(path), body)),
        decode(schema)
      ),
    postEmpty: (path: string) => Effect.asVoid(execute(HttpClientRequest.post(path))),
    delete: (path: string) => Effect.asVoid(execute(HttpClientRequest.delete(path)))
  }
})
