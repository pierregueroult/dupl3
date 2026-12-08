import { Schema } from "effect"
import { Amount } from "./Amount.ts"
import { Label } from "./Label.ts"

// A recurring payment (subscription, rent, salary...). `amount` is the signed
// movement on `accountId` (negative = money out). Each due date posts one
// balanced entry: `amount` on the account, `-amount` on the category's account.
export const RecurringPayment = Schema.Struct({
  id: Schema.String,
  description: Schema.String,
  amount: Amount,
  accountId: Schema.String,
  categoryId: Schema.String,
  dayOfMonth: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1), Schema.isLessThanOrEqualTo(31)),
  nextDate: Schema.DateFromString
})
export type RecurringPayment = typeof RecurringPayment.Type

export const NewRecurringPayment = Schema.Struct({
  description: Label,
  amount: Amount,
  accountId: Schema.String,
  categoryId: Schema.String,
  dayOfMonth: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1), Schema.isLessThanOrEqualTo(31))
})
export type NewRecurringPayment = typeof NewRecurringPayment.Type

export class UnknownRecurring extends Schema.TaggedError<UnknownRecurring>()("UnknownRecurring", {
  recurringId: Schema.String
}) {}

export class InvalidRecurring extends Schema.TaggedError<InvalidRecurring>()("InvalidRecurring", {
  reason: Schema.String
}) {}

// Date helpers (UTC, day-of-month clamped to the month's length).
export const daysInMonth = (year: number, month: number): number =>
  new Date(Date.UTC(year, month + 1, 0)).getUTCDate()

export const occurrence = (dayOfMonth: number, year: number, month: number): Date =>
  new Date(Date.UTC(year, month, Math.min(dayOfMonth, daysInMonth(year, month))))

// The first occurrence of `dayOfMonth` strictly after `from`.
export const nextOccurrence = (dayOfMonth: number, from: Date): Date => {
  const y = from.getUTCFullYear()
  const m = from.getUTCMonth()
  const candidate = occurrence(dayOfMonth, y, m)
  return candidate.getTime() <= from.getTime() ? occurrence(dayOfMonth, y, m + 1) : candidate
}

// The idempotency key of one occurrence: processing the same due date twice
// (concurrent runs, crash between post and bookkeeping) never double-posts.
export const occurrenceKey = (paymentId: string, date: Date): string =>
  `recurring:${paymentId}:${date.toISOString().slice(0, 10)}`

// One month after `date`, clamped to `dayOfMonth`.
export const advanceMonth = (date: Date, dayOfMonth: number): Date =>
  occurrence(dayOfMonth, date.getUTCFullYear(), date.getUTCMonth() + 1)
