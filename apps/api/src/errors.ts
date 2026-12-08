import type { DuplicateEmail, InvalidCredentials, Unauthorized, WeakPassword } from "@dupl3/auth"
import type {
  CobolError,
  CsvImportError,
  DuplicateCategory,
  InvalidBudget,
  InvalidEntry,
  InvalidLoan,
  InvalidRecurring,
  UnbalancedEntry,
  UnknownAccount,
  UnknownCategory,
  UnknownEntry
} from "@dupl3/ledger"
import { Effect, type Schema } from "effect"
import { absurd } from "effect/Function"
import { HttpRouter, HttpServerResponse } from "effect/http"

// Every typed error a route may fail with.
export type DomainError =
  | Unauthorized
  | InvalidCredentials
  | DuplicateEmail
  | WeakPassword
  | UnknownAccount
  | UnknownCategory
  | UnknownEntry
  | DuplicateCategory
  | UnbalancedEntry
  | InvalidEntry
  | InvalidBudget
  | InvalidRecurring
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
    case "UnbalancedEntry":
      return Effect.succeed(text(`unbalanced entry, difference: ${error.difference}`, 422))
    case "CsvImportError":
      return Effect.succeed(text(`line ${error.line}: ${error.reason}`, 422))
    case "WeakPassword":
    case "InvalidEntry":
    case "InvalidBudget":
    case "InvalidRecurring":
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

export const DomainErrors = HttpRouter.middleware<{ handles: DomainError | Schema.SchemaError }>()(
  Effect.succeed((effect) =>
    effect.pipe(Effect.catchTags({
      Unauthorized: toResponse,
      InvalidCredentials: toResponse,
      DuplicateEmail: toResponse,
      WeakPassword: toResponse,
      UnknownAccount: toResponse,
      UnknownCategory: toResponse,
      UnknownEntry: toResponse,
      DuplicateCategory: toResponse,
      UnbalancedEntry: toResponse,
      InvalidEntry: toResponse,
      InvalidBudget: toResponse,
      InvalidRecurring: toResponse,
      InvalidLoan: toResponse,
      CsvImportError: toResponse,
      CobolError: toResponse,
      SchemaError: invalidRequest
    }))),
  { global: true }
)
