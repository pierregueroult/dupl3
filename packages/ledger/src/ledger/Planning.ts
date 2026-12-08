import { Effect } from "effect"
import * as Amount from "../Amount.ts"
import { InvalidBudget, type NewBudget, UnknownBudget } from "../Budget.ts"
import { InvalidRule, MIN_PATTERN_LENGTH, type NewCategoryRule, UnknownRule, matchKey } from "../Rule.ts"
import { type LedgerCore, orFail } from "./Core.ts"

// Monthly budgets and categorization rules.
export const makePlanning = ({ repository, requireCategory }: LedgerCore) => {
  const setBudget = (input: NewBudget) =>
    Effect.gen(function*() {
      const category = yield* requireCategory(input.categoryId)
      const accounts = yield* repository.listAccounts
      if (accounts.find((a) => a.id === category.accountId)?.type !== "Expense") {
        return yield* new InvalidBudget({ reason: "budgets limit spending: choose an expense category" })
      }
      if (!Amount.isPositive(input.amount)) {
        return yield* new InvalidBudget({ reason: "budget amount must be positive" })
      }
      return yield* repository.upsertBudget({ id: crypto.randomUUID(), ...input })
    })

  const setRule = (input: NewCategoryRule) =>
    Effect.gen(function*() {
      yield* requireCategory(input.categoryId)
      if (matchKey(input.pattern).length < MIN_PATTERN_LENGTH) {
        return yield* new InvalidRule({ reason: `a pattern needs at least ${MIN_PATTERN_LENGTH} characters` })
      }
      return yield* repository.upsertRule({ id: crypto.randomUUID(), ...input })
    })

  return {
    setBudget,
    listBudgets: repository.listBudgets,
    removeBudget: (budgetId: string) => orFail(repository.deleteBudget(budgetId), () => new UnknownBudget({ budgetId })),
    setRule,
    listRules: repository.listRules,
    removeRule: (ruleId: string) => orFail(repository.deleteRule(ruleId), () => new UnknownRule({ ruleId }))
  }
}
