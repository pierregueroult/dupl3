import { Schema } from "effect"
import { Label } from "./Label.ts"

// The five double-entry account types.
export const AccountType = Schema.Literals([
  "Asset",
  "Liability",
  "Income",
  "Expense",
  "Equity"
])
export type AccountType = typeof AccountType.Type

// Milestone 01 supports EUR only; the currency stays explicit in the model
// so multi-currency can come later without changing stored data.
export const Currency = Schema.Literals(["EUR"])
export type Currency = typeof Currency.Type

export const Account = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  type: AccountType,
  currency: Currency
})
export type Account = typeof Account.Type

export const NewAccount = Schema.Struct({
  name: Label,
  type: AccountType,
  currency: Currency
})
export type NewAccount = typeof NewAccount.Type

export class UnknownAccount extends Schema.TaggedError<UnknownAccount>()("UnknownAccount", {
  accountId: Schema.String
}) {}
