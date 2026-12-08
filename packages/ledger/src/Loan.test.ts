import { expect, test } from "bun:test"
import { Schema } from "effect"
import { NewLoan } from "./Loan.ts"

const loan = (annualRate: string) => ({ name: "Car", principal: "10000", annualRate, months: 12, accountId: "a" })

test("a loan rate accepts up to 6 decimals, unlike money amounts", () => {
  const decode = Schema.decodeUnknownExit(NewLoan)
  expect(decode(loan("0.03875"))._tag).toBe("Success")
  expect(decode(loan("0.999999"))._tag).toBe("Success")
  for (const bad of ["0.0000001", "1", "-0.01", "abc"]) expect(decode(loan(bad))._tag).toBe("Failure")
})
