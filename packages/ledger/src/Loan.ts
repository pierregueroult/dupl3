import { Schema } from "effect"
import { Amount } from "./Amount.ts"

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

export const NewLoan = Schema.Struct({
  name: Schema.String,
  principal: Amount,
  annualRate: Amount,
  months: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  accountId: Schema.String
})
export type NewLoan = typeof NewLoan.Type

export class InvalidLoan extends Schema.TaggedError<InvalidLoan>()("InvalidLoan", {
  reason: Schema.String
}) {}
