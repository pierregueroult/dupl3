import { Schema } from "effect"
import * as A from "./Amount.ts"
import { Amount } from "./Amount.ts"
import { Label } from "./Label.ts"
import { occurrence } from "./Recurring.ts"

// One line of a loan amortization schedule (1-based month index).
export const AmortLine = Schema.Struct({
  month: Schema.Int,
  payment: Amount,
  interest: Amount,
  capital: Amount,
  balance: Amount
})
export type AmortLine = typeof AmortLine.Type

// A loan is a Liability account plus its amortization schedule. Drawing the
// loan posts `+principal` on the asset account and `-principal` on the
// liability; each repayment posts capital+interest out of the asset account.
export const Loan = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  assetAccountId: Schema.String,
  liabilityAccountId: Schema.String,
  interestAccountId: Schema.String,
  principal: Amount,
  annualRate: Amount,
  months: Schema.Int,
  startDate: Schema.DateFromString,
  schedule: Schema.Array(AmortLine),
  paidMonths: Schema.Int
})
export type Loan = typeof Loan.Type

export const MAX_LOAN_MONTHS = 1200

export const NewLoan = Schema.Struct({
  name: Label,
  principal: Amount,
  annualRate: Amount,
  months: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1), Schema.isLessThanOrEqualTo(MAX_LOAN_MONTHS)),
  accountId: Schema.String
})
export type NewLoan = typeof NewLoan.Type

export class InvalidLoan extends Schema.TaggedError<InvalidLoan>()("InvalidLoan", {
  reason: Schema.String
}) {}

// amortize.cob computes in cents (PIC S9(13)V99) with a rate field of
// PIC 9V9(6): a principal with more than 2 decimals would be repaid short of
// what was drawn, and a rate outside [0, 1) or with more than 6 decimals would
// be silently truncated. Reject those instead.
export const validateNewLoan = (input: NewLoan): InvalidLoan | undefined => {
  if (!A.isPositive(input.principal)) return new InvalidLoan({ reason: "principal must be positive" })
  if (A.fractionDigits(input.principal) > 2) {
    return new InvalidLoan({ reason: "principal must have at most 2 decimal places" })
  }
  if (A.isNegative(input.annualRate) || A.Order(input.annualRate, A.fromString("1")) >= 0) {
    return new InvalidLoan({ reason: "annualRate must be a fraction in [0, 1), e.g. 0.035 for 3.5%" })
  }
  if (A.fractionDigits(input.annualRate) > 6) {
    return new InvalidLoan({ reason: "annualRate must have at most 6 decimal places" })
  }
  return undefined
}

// Due date of installment `n` (1-based): n months after the drawing, on the
// drawing's day of month, clamped to the month's length.
export const installmentDueDate = (startDate: Date, n: number): Date =>
  occurrence(startDate.getUTCDate(), startDate.getUTCFullYear(), startDate.getUTCMonth() + n)

export const installmentKey = (loanId: string, n: number): string => `loan:${loanId}:${n}`
