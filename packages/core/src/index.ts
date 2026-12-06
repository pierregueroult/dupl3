import { Effect } from "effect"

const program = Effect.gen(function* () {
  yield* Effect.log("Hello from Effect in a Bun monorepo")
  return "ok"
})

Effect.runPromise(program).then(console.log)
