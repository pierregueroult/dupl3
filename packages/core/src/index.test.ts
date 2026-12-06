import { expect, test } from "bun:test"
import { Effect } from "effect"

test("effect program runs", async () => {
  const result = await Effect.runPromise(Effect.succeed(42))
  expect(result).toBe(42)
})
