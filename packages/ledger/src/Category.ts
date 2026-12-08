import { Schema } from "effect"
import { Currency } from "./Account.ts"
import { Label } from "./Label.ts"

// A category is a named bucket backed by an Expense or Income account: in
// double-entry, categorizing a transaction means posting to that account.
export const Category = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  accountId: Schema.String
})
export type Category = typeof Category.Type

export const NewCategory = Schema.Struct({
  name: Label,
  accountType: Schema.Literals(["Expense", "Income"]),
  currency: Currency
})
export type NewCategory = typeof NewCategory.Type

export class UnknownCategory extends Schema.TaggedError<UnknownCategory>()("UnknownCategory", {
  categoryId: Schema.String
}) {}

export class DuplicateCategory extends Schema.TaggedError<DuplicateCategory>()("DuplicateCategory", {
  name: Schema.String
}) {}
