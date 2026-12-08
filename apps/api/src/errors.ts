import type { DuplicateEmail, InvalidCredentials, Unauthorized, WeakPassword } from "@dupl3/auth"
import type {
  CobolError,
  CsvImportError,
  DuplicateCategory,
  InvalidBudget,
  InvalidEntry,
  InvalidLoan,
  InvalidRecurring,
  InvalidRule,
  UnbalancedEntry,
  UnknownBudget,
  UnknownRecurring,
  UnknownRule,
  UnknownAccount,
  UnknownCategory,
  UnknownEntry
} from "@dupl3/ledger"
import { Effect, type Schema } from "effect"
import { absurd } from "effect/Function"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"

// Every typed error a route may fail with.
export type DomainError =
  | Unauthorized
  | InvalidCredentials
  | DuplicateEmail
  | WeakPassword
  | UnknownAccount
  | UnknownCategory
  | UnknownEntry
  | UnknownBudget
  | UnknownRecurring
  | UnknownRule
  | DuplicateCategory
  | UnbalancedEntry
  | InvalidEntry
  | InvalidBudget
  | InvalidRecurring
  | InvalidRule
  | InvalidLoan
  | CsvImportError
  | CobolError

const text = (body: string, status: number) => HttpServerResponse.text(body, { status })

// The one place where a domain error becomes an HTTP answer (plain-text
// reason, read by the web client).
export const toResponse = (error: DomainError): Effect.Effect<HttpServerResponse.HttpServerResponse> => {
  switch (error._tag) {
    case "Unauthorized":
    case "InvalidCredentials":
      return Effect.succeed(text(error.reason, 401))
    case "DuplicateEmail":
      // No echo of the address: the answer is the same for every email.
      return Effect.succeed(text("email already registered", 409))
    case "DuplicateCategory":
      return Effect.succeed(text(`category already exists: ${error.name}`, 409))
    case "UnknownAccount":
      return Effect.succeed(text(`unknown account: ${error.accountId}`, 404))
    case "UnknownCategory":
      return Effect.succeed(text(`unknown category: ${error.categoryId}`, 404))
    case "UnknownEntry":
      return Effect.succeed(text(`unknown entry: ${error.entryId}`, 404))
    case "UnknownBudget":
      return Effect.succeed(text(`unknown budget: ${error.budgetId}`, 404))
    case "UnknownRecurring":
      return Effect.succeed(text(`unknown recurring payment: ${error.recurringId}`, 404))
    case "UnknownRule":
      return Effect.succeed(text(`unknown rule: ${error.ruleId}`, 404))
    case "UnbalancedEntry":
      return Effect.succeed(text(`unbalanced entry, difference: ${error.difference}`, 422))
    case "CsvImportError":
      return Effect.succeed(text(`line ${error.line}: ${error.reason}`, 422))
    case "WeakPassword":
    case "InvalidEntry":
    case "InvalidBudget":
    case "InvalidRecurring":
    case "InvalidRule":
    case "InvalidLoan":
      return Effect.succeed(text(error.reason, 422))
    case "CobolError":
      // Internal detail (paths, stderr) goes to the log, not to the client.
      return Effect.as(Effect.logError("COBOL computation failed", error.reason), text("computation failed", 500))
    default:
      return absurd(error)
  }
}

// A request that does not match its schema: the validation message only
// describes the expected shape, so it is safe and useful to send back.
const invalidRequest = (error: Schema.SchemaError) => Effect.succeed(text(error.message, 400))

// One handler per domain error, checked by the compiler: an error added to
// DomainError without a handler here would answer a bare 500.
const handlers: {
  readonly [Tag in DomainError["_tag"]]: (
    error: Extract<DomainError, { readonly _tag: Tag }>
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse>
} = {
  Unauthorized: toResponse,
  InvalidCredentials: toResponse,
  DuplicateEmail: toResponse,
  WeakPassword: toResponse,
  UnknownAccount: toResponse,
  UnknownCategory: toResponse,
  UnknownEntry: toResponse,
  UnknownBudget: toResponse,
  UnknownRecurring: toResponse,
  UnknownRule: toResponse,
  DuplicateCategory: toResponse,
  UnbalancedEntry: toResponse,
  InvalidEntry: toResponse,
  InvalidBudget: toResponse,
  InvalidRecurring: toResponse,
  InvalidRule: toResponse,
  InvalidLoan: toResponse,
  CsvImportError: toResponse,
  CobolError: toResponse
}

// Every answer, once its domain error (if any) has become a response: API
// answers carry personal financial data and are never stored by the browser
// or a proxy; pages are rendered again on each visit so they always link the
// current bundle. A route that chose its own policy (hashed assets) keeps it.
const withCachePolicy = (response: HttpServerResponse.HttpServerResponse, url: string) =>
  response.headers["cache-control"] !== undefined
    ? response
    : HttpServerResponse.setHeader(response, "cache-control", url.startsWith("/api/") ? "no-store" : "no-cache")

export const DomainErrors = HttpRouter.middleware<{ handles: DomainError | Schema.SchemaError }>()(
  Effect.succeed((effect) =>
    Effect.gen(function*() {
      const request = yield* HttpServerRequest.HttpServerRequest
      const response = yield* effect.pipe(Effect.catchTags({ ...handlers, SchemaError: invalidRequest }))
      return withCachePolicy(response, request.url)
    })
  ),
  { global: true }
)
