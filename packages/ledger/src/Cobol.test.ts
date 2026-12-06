import { expect, test } from "bun:test"
import { BunServices } from "@effect/platform-bun"
import { Effect } from "effect"
import * as Amount from "./Amount.ts"
import { Cobol } from "./Cobol.ts"
import * as L from "./index.ts"
import { balancesRef, validateEntryRef } from "./Reference.ts"

const withCobol = <A, E>(effect: Effect.Effect<A, E, Cobol>) =>
  Effect.runPromise(effect.pipe(Effect.provide(Cobol.layer), Effect.provide(BunServices.layer)))

// Deterministic PRNG (mulberry32) so property-style tests are reproducible.
const rng = (seed: number) => () => {
  seed |= 0
  seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

const randomAmount = (rand: () => number, maxInt = 1000): string => {
  const int = Math.floor(rand() * maxInt)
  const frac = Math.floor(rand() * 10000) / 10000
  const value = int + frac
  return (rand() < 0.5 ? "-" : "") + Amount.format(Amount.fromString(String(value.toFixed(4))))
}

test("COBOL validate.cob agrees with the TypeScript reference on random entries", async () => {
  await withCobol(Effect.gen(function*() {
    const cobol = yield* Cobol
    const rand = rng(42)
    for (let i = 0; i < 60; i++) {
      const n = 2 + Math.floor(rand() * 5)
      const postings = Array.from({ length: n }, (_, k) => ({
        accountId: `acc${k}`,
        amount: randomAmount(rand)
      }))
      // Half the entries are made balanced by construction.
      if (i % 2 === 0) {
        const sum = Amount.sumAll(postings.slice(1).map((p) => Amount.fromString(p.amount)))
        postings[0] = { accountId: "acc0", amount: Amount.format(Amount.negate(sum)) }
      }
      const fromCobol = yield* cobol.validateEntry({ id: `e${i}`, postings })
      const fromRef = validateEntryRef(postings)
      expect(fromCobol.status).toBe(fromRef.status)
      expect(fromCobol.postings).toBe(fromRef.postings)
      if (fromRef.status === "UNBALANCED") {
        expect(Amount.equals(Amount.fromString(fromCobol.difference!), Amount.fromString(fromRef.difference!))).toBe(true)
      }
    }
  }))
})

test("COBOL validate.cob rejects invalid amounts, overflow and bad versions explicitly", async () => {
  await withCobol(Effect.gen(function*() {
    const cobol = yield* Cobol
    const cases: Array<[ReadonlyArray<{ accountId: string; amount: string }>, typeof L.ValidationStatus.Type]> = [
      [[{ accountId: "a", amount: "1.23456" }, { accountId: "b", amount: "-1.23456" }], "INVALID_AMOUNT"],
      [[{ accountId: "a", amount: "abc" }, { accountId: "b", amount: "0" }], "INVALID_AMOUNT"],
      [[{ accountId: "a", amount: "12345678901234.0" }, { accountId: "b", amount: "-12345678901234.0" }], "OVERFLOW"],
      [[{ accountId: "a", amount: "1" }], "INVALID_INPUT"]
    ]
    for (const [postings, expected] of cases) {
      const result = yield* cobol.validateEntry({ id: "x", postings })
      expect(result.status).toBe(expected)
    }
  }))
})

test("COBOL balances agree with the TypeScript reference on random postings", async () => {
  await withCobol(Effect.gen(function*() {
    const cobol = yield* Cobol
    const rand = rng(7)
    for (let round = 0; round < 20; round++) {
      const n = 1 + Math.floor(rand() * 40)
      const postings = Array.from({ length: n }, () => ({
        accountId: `acc${Math.floor(rand() * 6)}`,
        amount: Amount.fromString(randomAmount(rand))
      }))
      const csv = postings.map((p) => `${p.accountId},${Amount.format(p.amount)},1`).join("\n")
      const fromCobol = yield* cobol.balancesFromCsv(csv)
      const fromRef = balancesRef(postings)
      expect(fromCobol.length).toBe(fromRef.length)
      for (const ref of fromRef) {
        const cob = fromCobol.find((b) => b.accountId === ref.accountId)
        expect(cob).toBeDefined()
        expect(Amount.equals(cob!.balance, ref.balance)).toBe(true)
      }
    }
  }))
})
