import { Context, Effect, FileSystem, Layer, Path, Schema } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { Amount, fromString } from "./Amount.ts"

export class CobolError extends Schema.TaggedError<CobolError>()("CobolError", {
  reason: Schema.String
}) {}

export interface AccountBalance {
  readonly accountId: string
  readonly balance: Amount
}

// Compiles and runs the GnuCOBOL program that computes account balances.
// COBOL owns the deterministic fixed-point arithmetic of the ledger totals.
export class Cobol extends Context.Service<Cobol, {
  readonly balancesFromCsv: (
    csv: string
  ) => Effect.Effect<ReadonlyArray<AccountBalance>, CobolError>
}>()("dupl3/Cobol") {
  static readonly layer = Layer.effect(
    Cobol,
    Effect.gen(function*() {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path

      const src = new URL("../cobol/balances.cob", import.meta.url).pathname
      const dir = yield* fs.makeTempDirectory()
      const bin = path.join(dir, "balances")

      yield* spawner.string(ChildProcess.make("cobc", ["-x", "-free", "-o", bin, src])).pipe(
        Effect.mapError((error) => new CobolError({ reason: `cobc failed: ${error.message}` }))
      )

      const balancesFromCsv = (csv: string) =>
        Effect.gen(function*() {
          const file = path.join(dir, "postings.csv")
          yield* fs.writeFileString(file, csv).pipe(
            Effect.mapError((error) => new CobolError({ reason: `write failed: ${error.message}` }))
          )
          const lines = yield* spawner.lines(ChildProcess.make(bin, [file])).pipe(
            Effect.mapError((error) => new CobolError({ reason: `balances failed: ${error.message}` }))
          )
          return lines
            .filter((line) => line.trim() !== "")
            .map((line) => {
              const [accountId, amount] = line.split(",")
              return { accountId: accountId!.trim(), balance: fromString(amount!.trim()) }
            })
        })

      return Cobol.of({ balancesFromCsv })
    })
  )
}
