import { Schema } from "effect"
import { Amount } from "./Amount.ts"

// A monthly spending limit on one category.
export const Budget = Schema.Struct({
  id: Schema.String,
  categoryId: Schema.String,
  amount: Amount
})
export type Budget = typeof Budget.Type

export const NewBudget = Schema.Struct({
  categoryId: Schema.String,
  amount: Amount
})
export type NewBudget = typeof NewBudget.Type

export const BudgetStatus = Schema.Struct({
  budgetId: Schema.String,
  categoryId: Schema.String,
  name: Schema.String,
  amount: Amount,
  spent: Amount,
  remaining: Amount
})
export type BudgetStatus = typeof BudgetStatus.Type

export class UnknownBudget extends Schema.TaggedError<UnknownBudget>()("UnknownBudget", {
  budgetId: Schema.String
}) {}

export class InvalidBudget extends Schema.TaggedError<InvalidBudget>()("InvalidBudget", {
  reason: Schema.String
}) {}
