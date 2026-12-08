import { expect, test } from "bun:test"
import { buildPostings, normalizeAmount } from "./entryForm.ts"

test("normalizeAmount accepts a decimal comma and refuses signs, zero and over-precision", () => {
  expect(normalizeAmount(" 12,50 ")).toBe("12.50")
  expect(normalizeAmount("-5")).toBeUndefined()
  expect(normalizeAmount("+5")).toBeUndefined()
  expect(normalizeAmount("0")).toBeUndefined()
  expect(normalizeAmount("1.23456")).toBeUndefined()
  expect(normalizeAmount("abc")).toBeUndefined()
})

const base = { amount: "10", accountId: "checking", otherAccountId: "", categoryAccountId: "food" }

test("expense and income move money between the account and the category", () => {
  expect(buildPostings({ ...base, kind: "expense" })).toEqual({
    _tag: "Postings",
    postings: [{ accountId: "food", amount: "10" }, { accountId: "checking", amount: "-10" }]
  })
  expect(buildPostings({ ...base, kind: "income" })).toEqual({
    _tag: "Postings",
    postings: [{ accountId: "checking", amount: "10" }, { accountId: "food", amount: "-10" }]
  })
})

test("missing category, same-account transfer and bad amount are refused before any request", () => {
  expect(buildPostings({ ...base, kind: "expense", categoryAccountId: undefined })._tag).toBe("Invalid")
  expect(buildPostings({ ...base, kind: "transfer", otherAccountId: "checking" })._tag).toBe("Invalid")
  expect(buildPostings({ ...base, kind: "expense", amount: "-5" })._tag).toBe("Invalid")
})
