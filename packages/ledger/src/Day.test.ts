import { expect, test } from "bun:test"
import { Schema } from "effect"
import { NewEntry } from "./Entry.ts"
import { parseIsoDay } from "./Day.ts"

const entry = (date: string) => ({
  date,
  description: "Marché",
  postings: [{ accountId: "a", amount: "1" }, { accountId: "b", amount: "-1" }]
})

test("parseIsoDay accepts real calendar days only", () => {
  expect(parseIsoDay("2028-02-29")?.toISOString()).toBe("2028-02-29T00:00:00.000Z")
  for (const bad of ["2026-02-29", "2026-02-30", "2026-13-01", "2026-1-01", "2026-01-01T10:00:00Z", ""]) {
    expect(parseIsoDay(bad)).toBeUndefined()
  }
})

test("a new entry rejects a day that does not exist instead of rolling it over", () => {
  const decode = Schema.decodeUnknownExit(NewEntry)
  expect(decode(entry("2026-02-30"))._tag).toBe("Failure")
  expect(() => Schema.decodeUnknownSync(NewEntry)(entry("2026-02-30"))).toThrow("Expected a calendar day YYYY-MM-DD")
  expect(decode(entry("2026-11-02T13:00:00+14:00"))._tag).toBe("Failure")
  const ok = Schema.decodeUnknownSync(NewEntry)(entry("2026-11-02"))
  expect(ok.date.toISOString()).toBe("2026-11-02T00:00:00.000Z")
  expect(Schema.encodeSync(NewEntry)(ok).date).toBe("2026-11-02")
})
