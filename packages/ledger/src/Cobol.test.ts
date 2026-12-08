import { expect, test } from "bun:test"
import { BunServices } from "@effect/platform-bun"
import { Effect } from "effect"
import * as Amount from "./Amount.ts"
import { Cobol } from "./Cobol.ts"
import * as L from "./index.ts"
import {
  amortizeRef,
  balancesRef,
  forecastRef,
  type RefAccountType,
  spendingRef,
  summaryRef,
  trialBalanceRef,
  validateEntryRef
} from "./Reference.ts"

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

test("concurrent COBOL calls never read each other's input", async () => {
  await withCobol(Effect.gen(function*() {
    const cobol = yield* Cobol
    const calls = Array.from({ length: 12 }, (_, i) =>
      cobol.balancesFromCsv(`acct-${i},${i + 1},0`).pipe(
        Effect.map((rows) => ({ i, rows }))
      ))
    const results = yield* Effect.all(calls, { concurrency: "unbounded" })
    for (const { i, rows } of results) {
      expect(rows.map((r) => [r.accountId, Amount.format(r.balance)])).toEqual([[`acct-${i}`, String(i + 1)]])
    }
  }))
})

test("a crashing COBOL program is an error, never an empty result", async () => {
  await withCobol(Effect.gen(function*() {
    const cobol = yield* Cobol
    // More distinct accounts than balances.cob's table holds: it stops with
    // a non-zero exit code before printing anything.
    const csv = Array.from({ length: 1001 }, (_, i) => `acct-${i},1,0`).join("\n")
    const error = yield* Effect.flip(cobol.balancesFromCsv(csv))
    expect(error._tag).toBe("CobolError")
  }))
})

test("summary keeps every digit of the largest amounts", async () => {
  await withCobol(Effect.gen(function*() {
    const cobol = yield* Cobol
    const totals = yield* cobol.summary("A,a,Asset\nA,l,Liability\nP,a,-123456789012.1234\nP,l,123456789012.1234")
    expect(Amount.format(totals.assets)).toBe("-123456789012.1234")
  }))
})

const randomDay = (rand: () => number): string => {
  const year = 2026 + Math.floor(rand() * 3)
  const month = 1 + Math.floor(rand() * 12)
  const length = new Date(Date.UTC(year, month, 0)).getUTCDate()
  const day = 1 + Math.floor(rand() * length)
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`
}

const sameAmounts = (
  fromCobol: ReadonlyArray<readonly [string, Amount.Amount]>,
  fromRef: ReadonlyArray<readonly [string, Amount.Amount]>
) => {
  expect(fromCobol.map(([key]) => key)).toEqual(fromRef.map(([key]) => key))
  fromRef.forEach(([key, amount], i) => {
    if (!Amount.equals(fromCobol[i]![1], amount)) {
      throw new Error(`${key}: COBOL ${Amount.format(fromCobol[i]![1])}, reference ${Amount.format(amount)}`)
    }
  })
}

test("COBOL validates a batch of entries in one run, each like the reference, in order", async () => {
  await withCobol(Effect.gen(function*() {
    const cobol = yield* Cobol
    const rand = rng(11)
    const entries = Array.from({ length: 80 }, (_, i) => {
      const n = 1 + Math.floor(rand() * 5)
      const postings = Array.from({ length: n }, (_, k) => ({ accountId: `acc${k}`, amount: randomAmount(rand) }))
      if (i % 3 === 0 && n > 1) {
        const sum = Amount.sumAll(postings.slice(1).map((p) => Amount.fromString(p.amount)))
        postings[0] = { accountId: "acc0", amount: Amount.format(Amount.negate(sum)) }
      }
      if (i % 7 === 0) postings[0] = { accountId: "acc0", amount: "1.23456" }
      return { id: `entry-${i}`, postings }
    })
    const results = yield* cobol.validateEntries(entries)
    expect(results.length).toBe(entries.length)
    entries.forEach((entry, i) => {
      const ref = validateEntryRef(entry.postings)
      expect(results[i]!.status).toBe(ref.status)
      expect(results[i]!.postings).toBe(ref.postings)
      if (ref.status === "UNBALANCED") {
        expect(Amount.equals(Amount.fromString(results[i]!.difference!), Amount.fromString(ref.difference!))).toBe(true)
      }
    })
  }))
})

test("COBOL spending agrees with the reference on random dated postings", async () => {
  await withCobol(Effect.gen(function*() {
    const cobol = yield* Cobol
    const rand = rng(21)
    for (let round = 0; round < 15; round++) {
      const postings = Array.from({ length: 1 + Math.floor(rand() * 60) }, () => ({
        accountId: `acc${Math.floor(rand() * 8)}`,
        amount: Amount.fromString(randomAmount(rand, 10 ** (1 + Math.floor(rand() * 11)))),
        date: randomDay(rand)
      }))
      const month = randomDay(rand).slice(0, 7)
      const csv = postings.map((p) => `P,${p.accountId},${Amount.format(p.amount)},${p.date}`).join("\n")
      const fromCobol = yield* cobol.spendingFromCsv(csv, month)
      sameAmounts(
        fromCobol.map((b) => [b.accountId, b.balance] as const),
        spendingRef(postings, month).map((b) => [b.accountId, b.balance] as const)
      )
    }
  }))
})

test("COBOL summary agrees with the reference on random ledgers", async () => {
  await withCobol(Effect.gen(function*() {
    const cobol = yield* Cobol
    const rand = rng(31)
    const types: ReadonlyArray<RefAccountType> = ["Asset", "Liability", "Equity", "Income", "Expense"]
    for (let round = 0; round < 15; round++) {
      const accounts = Array.from({ length: 1 + Math.floor(rand() * 10) }, (_, i) => ({
        id: `acc${i}`,
        type: types[Math.floor(rand() * types.length)]!
      }))
      const postings = Array.from({ length: Math.floor(rand() * 60) }, () => ({
        accountId: accounts[Math.floor(rand() * accounts.length)]!.id,
        amount: Amount.fromString(randomAmount(rand, 10 ** (1 + Math.floor(rand() * 11))))
      }))
      const fromCobol = yield* cobol.summary([
        ...accounts.map((a) => `A,${a.id},${a.type}`),
        ...postings.map((p) => `P,${p.accountId},${Amount.format(p.amount)}`)
      ].join("\n"))
      const ref = summaryRef(accounts, postings)
      const keys = ["assets", "liabilities", "equity", "income", "expenses", "netWorth"] as const
      sameAmounts(keys.map((k) => [k, fromCobol[k]] as const), keys.map((k) => [k, ref[k]] as const))
    }
  }))
})

test("COBOL forecast agrees with the reference on random recurring payments and movements", async () => {
  await withCobol(Effect.gen(function*() {
    const cobol = yield* Cobol
    const rand = rng(41)
    for (let round = 0; round < 15; round++) {
      const recurring = Array.from({ length: Math.floor(rand() * 6) }, () => ({
        accountId: `acc${Math.floor(rand() * 5)}`,
        amount: Amount.fromString(randomAmount(rand)),
        dayOfMonth: 1 + Math.floor(rand() * 31),
        nextDate: randomDay(rand)
      }))
      const movements = Array.from({ length: Math.floor(rand() * 20) }, () => ({
        accountId: `acc${Math.floor(rand() * 5)}`,
        amount: Amount.fromString(randomAmount(rand)),
        date: randomDay(rand)
      }))
      const until = randomDay(rand)
      const csv = [
        ...recurring.map((r) => `R,${r.accountId},${Amount.format(r.amount)},${r.dayOfMonth},${r.nextDate}`),
        ...movements.map((m) => `E,${m.accountId},${Amount.format(m.amount)},${m.date}`)
      ].join("\n")
      const fromCobol = yield* cobol.forecastFromCsv(csv, until)
      sameAmounts(
        fromCobol.map((row) => [`${row.accountId}|${row.month}`, row.total] as const),
        forecastRef(recurring, movements, until).map((row) => [row.key, row.total] as const)
      )
    }
  }))
})

test("COBOL amortization agrees to the cent with the reference and ends at zero", async () => {
  await withCobol(Effect.gen(function*() {
    const cobol = yield* Cobol
    const rand = rng(51)
    const cases: Array<[string, string, number]> = [["10000", "0.06", 12], ["1200", "0", 7], ["250000", "0.0385", 300]]
    for (let round = 0; round < 25; round++) {
      const cents = 1 + Math.floor(rand() * 100_000_000)
      const rate = Math.floor(rand() * 300_000) / 1_000_000
      cases.push([Amount.format(Amount.fromString((cents / 100).toFixed(2))), Amount.format(Amount.fromString(rate.toFixed(6))), 1 + Math.floor(rand() * 480)])
    }
    for (const [principal, rate, months] of cases) {
      const fromCobol = yield* cobol.amortize(principal, rate, months)
      const ref = amortizeRef(principal, rate, months)
      expect(fromCobol.length).toBe(months)
      ref.forEach((line, i) => {
        const cob = fromCobol[i]!
        for (const field of ["payment", "interest", "capital", "balance"] as const) {
          if (!Amount.equals(cob[field], line[field])) {
            throw new Error(`${principal} @ ${rate} x ${months}, month ${line.month} ${field}: COBOL ${Amount.format(cob[field])}, reference ${Amount.format(line[field])}`)
          }
        }
      })
      expect(Amount.isZero(fromCobol[months - 1]!.balance)).toBe(true)
      // Constant payments: every month but the last pays the same amount.
      expect(new Set(fromCobol.slice(0, -1).map((l) => Amount.format(l.payment))).size).toBeLessThanOrEqual(1)
    }
  }))
})

test("COBOL trial balance agrees with the reference on random postings", async () => {
  await withCobol(Effect.gen(function*() {
    const cobol = yield* Cobol
    const rand = rng(61)
    for (let round = 0; round < 15; round++) {
      const postings = Array.from({ length: Math.floor(rand() * 80) }, () => ({
        accountId: `acc${Math.floor(rand() * 9)}`,
        amount: Amount.fromString(randomAmount(rand, 10 ** (1 + Math.floor(rand() * 11))))
      }))
      const fromCobol = yield* cobol.trialBalance(postings.map((p) => `${p.accountId},${Amount.format(p.amount)},0`).join("\n"))
      const ref = trialBalanceRef(postings)
      const flat = (rows: ReadonlyArray<{ accountId: string; debits: Amount.Amount; credits: Amount.Amount; balance: Amount.Amount }>) =>
        rows.flatMap((r) => [[`${r.accountId}:d`, r.debits], [`${r.accountId}:c`, r.credits], [`${r.accountId}:b`, r.balance]] as const)
      sameAmounts(flat([...fromCobol.accounts, fromCobol.total]), flat([...ref.accounts, ref.total]))
    }
  }))
})
