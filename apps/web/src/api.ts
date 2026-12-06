import { Effect } from "effect"
import { HttpClient, HttpClientRequest } from "effect/http"

export const TOKEN_KEY = "dupl3.token"

export const getToken = (): string | null => localStorage.getItem(TOKEN_KEY)

// The API client used by every query: base URL `/api` plus the session token
// when one exists.
export const authedClient = Effect.gen(function*() {
  const http = yield* HttpClient.HttpClient
  const token = getToken()
  const withBase = HttpClient.mapRequestInput(HttpClientRequest.prependUrl("/api"))
  const withAuth = token === null
    ? withBase(http)
    : HttpClient.mapRequestInput(HttpClientRequest.setHeader("authorization", `Bearer ${token}`))(withBase(http))
  return HttpClient.filterStatusOk(withAuth)
})
