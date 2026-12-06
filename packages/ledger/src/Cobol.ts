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



// Compiles and runs the GnuCOBOL programs that compute the ledger's financial
// figures. COBOL owns the deterministic fixed-point arithmetic.
export class Cobol extends Context.Service<Cobol, {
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
      yield* compile("balances.cob", bin("balances"))
      yield* compile("summary.cob", bin("summary"))
      yield* compile("spending.cob", bin("spending"))
      yield* compile("forecast.cob", bin("forecast"))
      yield* compile("amortize.cob", bin("amortize"))

      // Postings CSV lines: `accountId,amount,flag`. `flagFilter` ("0"/"1")
      // restricts the balances to postings with that flag.
      const balancesFromCsv = (csv: string, flagFilter?: string) =>
        Effect.gen(function*() {
          const file = path.join(dir, "postings.csv")
          yield* fs.writeFileString(file, csv).pipe(
            Effect.mapError((error) => new CobolError({ reason: `write failed: ${error.message}` }))
          )
          const args = flagFilter === undefined ? [file] : [file, flagFilter]
          const lines = yield* spawner.lines(ChildProcess.make(bin("balances"), args)).pipe(
            Effect.mapError((error) => new CobolError({ reason: `balances failed: ${error.message}` }))
          )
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
          const lines = yield* spawner.lines(ChildProcess.make(bin("summary"), [file])).pipe(
            Effect.mapError((error) => new CobolError({ reason: `summary failed: ${error.message}` }))
          )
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
          const lines = yield* spawner.lines(ChildProcess.make(bin("spending"), [file, month])).pipe(
            Effect.mapError((error) => new CobolError({ reason: `spending failed: ${error.message}` }))
          )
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
          const lines = yield* spawner.lines(ChildProcess.make(bin("forecast"), [file, until])).pipe(
            Effect.mapError((error) => new CobolError({ reason: `forecast failed: ${error.message}` }))
          )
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
          const lines = yield* spawner.lines(
            ChildProcess.make(bin("amortize"), [principal, annualRate, String(months)])
          ).pipe(
            Effect.mapError((error) => new CobolError({ reason: `amortize failed: ${error.message}` }))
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

      return Cobol.of({ balancesFromCsv, summary, spendingFromCsv, forecastFromCsv, amortize })
    })
  )
}
