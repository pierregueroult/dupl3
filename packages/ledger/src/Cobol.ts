import { Context, Effect, FileSystem, Layer, Path, Schema, Stream } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { Amount, fromString } from "./Amount.ts"
import type { AmortLine } from "./Loan.ts"
import type { AccountBalance } from "./Reports.ts"

export class CobolError extends Schema.TaggedError<CobolError>()("CobolError", {
  reason: Schema.String
}) {}

// Totals by account type, as computed by summary.cob.
export interface AccountTypeTotals {
  readonly assets: Amount
  readonly liabilities: Amount
  readonly equity: Amount
  readonly income: Amount
  readonly expenses: Amount
  readonly netWorth: Amount
}

export interface TrialRow {
  readonly accountId: string
  readonly debits: Amount
  readonly credits: Amount
  readonly balance: Amount
}

export interface TrialRows {
  readonly accounts: ReadonlyArray<TrialRow>
  readonly total: TrialRow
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
// figures: entry validation in batches (validate.cob), balances, totals by
// account type, monthly spending, the cash-flow forecast and annuity loan
// schedules. COBOL owns the deterministic fixed-point arithmetic.
export class Cobol extends Context.Service<Cobol, {
  readonly validateEntry: (entry: EntryInput) => Effect.Effect<ValidationResult, CobolError>
  readonly validateEntries: (
    entries: ReadonlyArray<EntryInput>
  ) => Effect.Effect<ReadonlyArray<ValidationResult>, CobolError>
  readonly balancesFromCsv: (
    csv: string,
    flagFilter?: string
  ) => Effect.Effect<ReadonlyArray<AccountBalance>, CobolError>
  readonly summary: (ledgerFile: string) => Effect.Effect<AccountTypeTotals, CobolError>
  readonly spendingFromCsv: (
    csv: string,
    month: string
  ) => Effect.Effect<ReadonlyArray<AccountBalance>, CobolError>
  readonly forecastFromCsv: (
    csv: string,
    until: string
  ) => Effect.Effect<ReadonlyArray<ForecastRow>, CobolError>
  readonly trialBalance: (csv: string) => Effect.Effect<TrialRows, CobolError>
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
      const dir = yield* fs.makeTempDirectoryScoped()
      const bin = (name: string) => path.join(dir, name)

      // Runs a process to completion and returns its stdout lines. A non-zero
      // exit code is a failure: a crashed COBOL program must never be read as
      // an empty (all-zero) result.
      const runToCompletion = (command: ReturnType<typeof ChildProcess.make>, label: string) =>
        Effect.scoped(Effect.gen(function*() {
          const handle = yield* spawner.spawn(command)
          const [stdout, stderr, code] = yield* Effect.all([
            Stream.runCollect(Stream.splitLines(Stream.decodeText(handle.stdout))),
            Stream.mkString(Stream.decodeText(handle.stderr)),
            handle.exitCode
          ], { concurrency: "unbounded" })
          if (code !== 0) {
            return yield* new CobolError({ reason: `${label} exited with code ${code}: ${stderr.trim().slice(0, 500)}` })
          }
          return stdout
        })).pipe(
          Effect.mapError((error) =>
            error instanceof CobolError ? error : new CobolError({ reason: `${label} failed: ${error.message}` })
          )
        )

      const compile = (source: string, target: string) =>
        runToCompletion(ChildProcess.make("cobc", ["-x", "-free", "-o", target, path.join(cobolDir, source)]), `cobc ${source}`)
      yield* compile("validate.cob", bin("validate"))
      yield* compile("balances.cob", bin("balances"))
      yield* compile("summary.cob", bin("summary"))
      yield* compile("spending.cob", bin("spending"))
      yield* compile("forecast.cob", bin("forecast"))
      yield* compile("amortize.cob", bin("amortize"))
      yield* compile("trial.cob", bin("trial"))

      // Runs a compiled program and returns its stdout lines. Process
      // failures become CobolError; a subprocess that hangs is interrupted
      // after the timeout and reported as a CobolError too.
      const run = (command: ReturnType<typeof ChildProcess.make>) =>
        runToCompletion(command, "COBOL process").pipe(
          Effect.timeoutOrElse({
            duration: "10 seconds",
            orElse: () => Effect.fail(new CobolError({ reason: "COBOL subprocess timed out" }))
          })
        )

      // Every call writes its own input file: a fixed name shared by concurrent
      // requests would let one user's postings be computed (and returned) for
      // another. The file is removed once the program has run.
      const withInputFile = <A>(
        content: string,
        use: (file: string) => Effect.Effect<A, CobolError>
      ): Effect.Effect<A, CobolError> =>
        Effect.acquireUseRelease(
          Effect.sync(() => path.join(dir, `${crypto.randomUUID()}.txt`)).pipe(
            Effect.tap((file) => fs.writeFileString(file, content)),
            Effect.mapError((error) => new CobolError({ reason: `write failed: ${error.message}` }))
          ),
          use,
          (file) => fs.remove(file).pipe(Effect.ignore)
        )

      // COBOL output is parsed defensively: a malformed line is a CobolError,
      // not a defect.
      const parseOutput = <A>(parse: () => A): Effect.Effect<A, CobolError> =>
        Effect.try({
          try: parse,
          catch: (error) => new CobolError({ reason: `unexpected COBOL output: ${String(error)}` })
        })

      // Journal entry validation (validate.cob), any number of entries in one
      // run. Versioned input: `V2`, then per entry `ENTRY,<id>`,
      // `POST,<accountId>,<amount>`…, `END`. Results come back per entry, in
      // input order, and are checked against the ids that were sent.
      const validateEntries = (entries: ReadonlyArray<EntryInput>) =>
        Effect.gen(function*() {
          if (entries.length === 0) return []
          const input = [
            "V2",
            ...entries.flatMap((entry) => [
              `ENTRY,${entry.id}`,
              ...entry.postings.map((p) => `POST,${p.accountId},${p.amount}`),
              "END"
            ])
          ].join("\n")
          const lines = (yield* withInputFile(input, (file) => run(ChildProcess.make(bin("validate"), [file]))))
            .map((line) => line.trim())
            .filter((line) => line !== "")
          if (lines[0] !== "V2") {
            return yield* new CobolError({ reason: `validate.cob output missing version line: ${JSON.stringify(lines.slice(0, 3))}` })
          }
          const records: Array<Record<string, string>> = []
          for (const line of lines.slice(1)) {
            const sp = line.indexOf(" ")
            const key = sp === -1 ? line : line.slice(0, sp)
            const value = sp === -1 ? "" : line.slice(sp + 1).trim()
            if (key === "ENTRY") records.push({})
            const current = records[records.length - 1]
            if (current === undefined) return yield* new CobolError({ reason: `validate.cob output before any entry: ${line}` })
            current[key] = value
          }
          if (records.length !== entries.length) {
            return yield* new CobolError({ reason: `validate.cob returned ${records.length} results for ${entries.length} entries` })
          }
          return yield* Effect.forEach(records, (record, i) =>
            record["ENTRY"] !== entries[i]!.id
              ? Effect.fail(new CobolError({ reason: `validate.cob result ${i} is for "${record["ENTRY"]}", expected "${entries[i]!.id}"` }))
              : Effect.try({
                try: () =>
                  Schema.decodeUnknownSync(ValidationResult)({
                    status: record["STATUS"],
                    postings: Number(record["POSTINGS"]),
                    ...(record["DIFF"] !== undefined ? { difference: record["DIFF"] } : {}),
                    ...(record["REASON"] !== undefined ? { reason: record["REASON"] } : {})
                  }),
                catch: (error) => new CobolError({ reason: `invalid validate.cob output: ${String(error)}` })
              }))
        })

      const validateEntry = (entry: EntryInput) =>
        Effect.flatMap(validateEntries([entry]), (results) =>
          results[0] !== undefined
            ? Effect.succeed(results[0])
            : Effect.fail(new CobolError({ reason: "validate.cob returned no result" })))

      // Postings CSV lines: `accountId,amount,flag`. `flagFilter` ("0"/"1")
      // restricts the balances to postings with that flag.
      const balancesFromCsv = (csv: string, flagFilter?: string) =>
        Effect.gen(function*() {
          const lines = yield* withInputFile(csv, (file) =>
            run(ChildProcess.make(bin("balances"), flagFilter === undefined ? [file] : [file, flagFilter])))
          return yield* parseOutput(() =>
            lines
              .filter((line) => line.trim() !== "")
              .map((line) => {
                const [accountId, amount] = line.split(",")
                return { accountId: accountId!.trim(), balance: fromString(amount!.trim()) }
              })
          )
        })

      // The combined ledger file: `A,accountId,type` lines then
      // `P,accountId,amount` lines.
      const summary = (ledgerFile: string) =>
        Effect.gen(function*() {
          const lines = yield* withInputFile(ledgerFile, (file) => run(ChildProcess.make(bin("summary"), [file])))
          const values = yield* parseOutput(() => {
            const map = new Map<string, Amount>()
            for (const line of lines) {
              const [key, value] = line.split(",")
              if (key !== undefined && value !== undefined && value.trim() !== "") {
                map.set(key.trim(), fromString(value.trim()))
              }
            }
            return map
          })
          const keys = ["assets", "liabilities", "equity", "income", "expenses", "netWorth"] as const
          const missing = keys.find((key) => !values.has(key))
          if (missing !== undefined) {
            return yield* new CobolError({ reason: `summary missing key "${missing}"` })
          }
          const get = (key: typeof keys[number]): Amount => values.get(key) ?? fromString("0")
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
          const lines = yield* withInputFile(csv, (file) => run(ChildProcess.make(bin("spending"), [file, month])))
          return yield* parseOutput(() =>
            lines
              .filter((line) => line.trim() !== "")
              .map((line) => {
                const [accountId, amount] = line.split(",")
                return { accountId: accountId!.trim(), balance: fromString(amount!.trim()) }
              })
          )
        })

      // Movement sources, projected month by month up to `until`
      // (YYYY-MM-DD): `R,accountId,amount,dayOfMonth,nextDate` recurring
      // payments and `E,accountId,amount,date` single dated movements.
      const forecastFromCsv = (csv: string, until: string) =>
        Effect.gen(function*() {
          const lines = yield* withInputFile(csv, (file) => run(ChildProcess.make(bin("forecast"), [file, until])))
          return yield* parseOutput(() =>
            lines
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
          )
        })

      // Trial balance of postings CSV lines (`accountId,amount,flag`):
      // `accountId,debits,credits,balance` per account then a `TOTAL` line.
      const trialBalance = (csv: string) =>
        Effect.gen(function*() {
          const lines = yield* withInputFile(csv, (file) => run(ChildProcess.make(bin("trial"), [file])))
          const rows = yield* parseOutput(() =>
            lines
              .filter((line) => line.trim() !== "")
              .map((line): TrialRow => {
                const [accountId, debits, credits, balance] = line.split(",")
                return {
                  accountId: accountId!.trim(),
                  debits: fromString(debits!.trim()),
                  credits: fromString(credits!.trim()),
                  balance: fromString(balance!.trim())
                }
              })
          )
          const total = rows[rows.length - 1]
          if (total === undefined || total.accountId !== "TOTAL") {
            return yield* new CobolError({ reason: "trial.cob output has no TOTAL line" })
          }
          return { accounts: rows.slice(0, -1), total }
        })

      // Loan amortization schedule: `month,payment,interest,capital,balance`.
      const amortize = (principal: string, annualRate: string, months: number) =>
        Effect.gen(function*() {
          const lines = yield* run(
            ChildProcess.make(bin("amortize"), [principal, annualRate, String(months)])
          )
          return yield* parseOutput(() =>
            lines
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
          )
        })

      return Cobol.of({ validateEntry, validateEntries, balancesFromCsv, summary, spendingFromCsv, forecastFromCsv, trialBalance, amortize })
    })
  )
}
