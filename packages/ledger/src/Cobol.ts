import { Context, Effect, FileSystem, Layer, Path, Schema } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { Amount, fromString } from "./Amount.ts"
import type { AmortLine } from "./Loan.ts"

export class CobolError extends Schema.TaggedError<CobolError>()("CobolError", {
  reason: Schema.String
}) {}

export interface AccountBalance {
  readonly accountId: string
  readonly balance: Amount
}

export interface Summary {
  readonly assets: Amount
  readonly liabilities: Amount
  readonly equity: Amount
  readonly income: Amount
  readonly expenses: Amount
  readonly netWorth: Amount
}

export interface ForecastRow {
  readonly accountId: string
  readonly month: string
  readonly total: Amount
}

export const ValidationStatus = Schema.Literals([
  "OK",
  "UNBALANCED",
  "INVALID_AMOUNT",
  "OVERFLOW",
  "INVALID_INPUT"
])

// Structured result of validate.cob: the versioned output is parsed and
// validated with this Schema before the ledger trusts it.
export const ValidationResult = Schema.Struct({
  status: ValidationStatus,
  postings: Schema.Number,
  difference: Schema.optional(Schema.String),
  reason: Schema.optional(Schema.String)
})
export type ValidationResult = typeof ValidationResult.Type

export interface EntryInput {
  readonly id: string
  readonly postings: ReadonlyArray<{ readonly accountId: string; readonly amount: string }>
}

// Compiles and runs the GnuCOBOL programs that compute the ledger's financial
// figures. COBOL owns the deterministic fixed-point arithmetic: journal entry
// validation (validate.cob) and balance computation (balances.cob) included.
export class Cobol extends Context.Service<Cobol, {
  readonly validateEntry: (entry: EntryInput) => Effect.Effect<ValidationResult, CobolError>
  readonly balancesFromCsv: (
    csv: string,
    flagFilter?: string
  ) => Effect.Effect<ReadonlyArray<AccountBalance>, CobolError>
  readonly summary: (ledgerFile: string) => Effect.Effect<Summary, CobolError>
  readonly spendingFromCsv: (
    csv: string,
    month: string
  ) => Effect.Effect<ReadonlyArray<AccountBalance>, CobolError>
  readonly forecastFromCsv: (
    csv: string,
    until: string
  ) => Effect.Effect<ReadonlyArray<ForecastRow>, CobolError>
  readonly amortize: (
    principal: string,
    annualRate: string,
    months: number
  ) => Effect.Effect<ReadonlyArray<AmortLine>, CobolError>
}>()("dupl3/Cobol") {
  static readonly layer = Layer.effect(
    Cobol,
    Effect.gen(function*() {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path

      const cobolDir = new URL("../cobol", import.meta.url).pathname
      const dir = yield* fs.makeTempDirectory()
      const bin = (name: string) => path.join(dir, name)

      const compile = (source: string, target: string) =>
        spawner.string(ChildProcess.make("cobc", ["-x", "-free", "-o", target, path.join(cobolDir, source)])).pipe(
          Effect.mapError((error) => new CobolError({ reason: `cobc ${source} failed: ${error.message}` }))
        )
      yield* compile("validate.cob", bin("validate"))
      yield* compile("balances.cob", bin("balances"))
      yield* compile("summary.cob", bin("summary"))
      yield* compile("spending.cob", bin("spending"))
      yield* compile("forecast.cob", bin("forecast"))
      yield* compile("amortize.cob", bin("amortize"))

      // Runs a compiled program and returns its stdout lines. Process
      // failures become CobolError; a subprocess that hangs is interrupted
      // after the timeout and reported as a CobolError too.
      const run = (command: ReturnType<typeof ChildProcess.make>) =>
        spawner.lines(command).pipe(
          Effect.timeoutOrElse({
            duration: "10 seconds",
            orElse: () => Effect.fail(new CobolError({ reason: "COBOL subprocess timed out" }))
          }),
          Effect.mapError((error) =>
            error instanceof CobolError ? error : new CobolError({ reason: `COBOL process failed: ${error.message}` })
          )
        )

      // Journal entry validation (validate.cob). Versioned input file:
      // `V1` / `ENTRY,<id>` / `POST,<accountId>,<amount>`… / `END`.
      const validateEntry = (entry: EntryInput) =>
        Effect.gen(function*() {
          const file = path.join(dir, "entry.txt")
          const input = [
            "V1",
            `ENTRY,${entry.id}`,
            ...entry.postings.map((p) => `POST,${p.accountId},${p.amount}`),
            "END"
          ].join("\n")
          yield* fs.writeFileString(file, input).pipe(
            Effect.mapError((error) => new CobolError({ reason: `write failed: ${error.message}` }))
          )
          const lines = yield* run(ChildProcess.make(bin("validate"), [file]))
          const record: Record<string, string> = {}
          for (const line of lines) {
            const trimmed = line.trim()
            if (trimmed === "") continue
            const sp = trimmed.indexOf(" ")
            if (sp === -1) record[trimmed] = ""
            else record[trimmed.slice(0, sp)] = trimmed.slice(sp + 1).trim()
          }
          if (record["V1"] !== "") return yield* new CobolError({ reason: `validate.cob output missing version line: ${JSON.stringify(lines)}` })
          const result = yield* Effect.try({
            try: () =>
              Schema.decodeUnknownSync(ValidationResult)({
                status: record["STATUS"],
                postings: Number(record["POSTINGS"]),
                ...(record["DIFF"] !== undefined ? { difference: record["DIFF"] } : {}),
                ...(record["REASON"] !== undefined ? { reason: record["REASON"] } : {})
              }),
            catch: (error) => new CobolError({ reason: `invalid validate.cob output: ${String(error)}` })
          })
          return result
        })

      // Postings CSV lines: `accountId,amount,flag`. `flagFilter` ("0"/"1")
      // restricts the balances to postings with that flag.
      const balancesFromCsv = (csv: string, flagFilter?: string) =>
        Effect.gen(function*() {
          const file = path.join(dir, "postings.csv")
          yield* fs.writeFileString(file, csv).pipe(
            Effect.mapError((error) => new CobolError({ reason: `write failed: ${error.message}` }))
          )
          const args = flagFilter === undefined ? [file] : [file, flagFilter]
          const lines = yield* run(ChildProcess.make(bin("balances"), args))
          return lines
            .filter((line) => line.trim() !== "")
            .map((line) => {
              const [accountId, amount] = line.split(",")
              return { accountId: accountId!.trim(), balance: fromString(amount!.trim()) }
            })
        })

      // The combined ledger file: `A,accountId,type` lines then
      // `P,accountId,amount` lines.
      const summary = (ledgerFile: string) =>
        Effect.gen(function*() {
          const file = path.join(dir, "ledger.csv")
          yield* fs.writeFileString(file, ledgerFile).pipe(
            Effect.mapError((error) => new CobolError({ reason: `write failed: ${error.message}` }))
          )
          const lines = yield* run(ChildProcess.make(bin("summary"), [file]))
          const values = new Map<string, Amount>()
          for (const line of lines) {
            const [key, value] = line.split(",")
            if (key !== undefined && value !== undefined && value.trim() !== "") {
              values.set(key.trim(), fromString(value.trim()))
            }
          }
          const get = (key: string) => {
            const v = values.get(key)
            if (v === undefined) throw new CobolError({ reason: `summary missing key "${key}"` })
            return v
          }
          return {
            assets: get("assets"),
            liabilities: get("liabilities"),
            equity: get("equity"),
            income: get("income"),
            expenses: get("expenses"),
            netWorth: get("netWorth")
          }
        })

      // Postings with dates: `P,accountId,amount,YYYY-MM-DD` lines, filtered
      // by `month` (YYYY-MM).
      const spendingFromCsv = (csv: string, month: string) =>
        Effect.gen(function*() {
          const file = path.join(dir, "spending.csv")
          yield* fs.writeFileString(file, csv).pipe(
            Effect.mapError((error) => new CobolError({ reason: `write failed: ${error.message}` }))
          )
          const lines = yield* run(ChildProcess.make(bin("spending"), [file, month]))
          return lines
            .filter((line) => line.trim() !== "")
            .map((line) => {
              const [accountId, amount] = line.split(",")
              return { accountId: accountId!.trim(), balance: fromString(amount!.trim()) }
            })
        })

      // Recurring payments: `R,accountId,amount,dayOfMonth,nextDate` lines,
      // projected month by month up to `until` (YYYY-MM-DD).
      const forecastFromCsv = (csv: string, until: string) =>
        Effect.gen(function*() {
          const file = path.join(dir, "recurring.csv")
          yield* fs.writeFileString(file, csv).pipe(
            Effect.mapError((error) => new CobolError({ reason: `write failed: ${error.message}` }))
          )
          const lines = yield* run(ChildProcess.make(bin("forecast"), [file, until]))
          return lines
            .filter((line) => line.trim() !== "")
            .map((line) => {
              const [key, total] = line.split(",")
              const [accountId, month] = key!.split("|")
              return {
                accountId: accountId!.trim(),
                month: month!.trim(),
                total: fromString(total!.trim())
              }
            })
        })

      // Loan amortization schedule: `month,payment,interest,capital,balance`.
      const amortize = (principal: string, annualRate: string, months: number) =>
        Effect.gen(function*() {
          const lines = yield* run(
            ChildProcess.make(bin("amortize"), [principal, annualRate, String(months)])
          )
          return lines
            .filter((line) => line.trim() !== "")
            .map((line) => {
              const [month, payment, interest, capital, balance] = line.split(",")
              return {
                month: Number(month!.trim()),
                payment: fromString(payment!.trim()),
                interest: fromString(interest!.trim()),
                capital: fromString(capital!.trim()),
                balance: fromString(balance!.trim())
              }
            })
        })

      return Cobol.of({ validateEntry, balancesFromCsv, summary, spendingFromCsv, forecastFromCsv, amortize })
    })
  )
}
