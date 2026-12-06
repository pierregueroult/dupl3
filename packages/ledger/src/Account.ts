import { Schema } from "effect"

// The five double-entry account types.
export const AccountType = Schema.Literals([
  "Asset",
  "Liability",
  "Income",
  "Expense",
  "Equity"
])
export type AccountType = typeof AccountType.Type

export const Account = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  type: AccountType,
  currency: Schema.String
})
export type Account = typeof Account.Type

export const NewAccount = Schema.Struct({
  name: Schema.String,
  type: AccountType,
  currency: Schema.String
})
export type NewAccount = typeof NewAccount.Type

export class UnknownAccount extends Schema.TaggedError<UnknownAccount>()("UnknownAccount", {
  accountId: Schema.String
}) {}
