import { Route } from "effect/ui"

export const AppRoute = Route.union({
  Index: Route.make("/"),
  Accounts: Route.make("/accounts"),
  Transactions: Route.make("/transactions"),
  Planning: Route.make("/planning"),
  PlanningBudgets: Route.make("/planning/budgets"),
  PlanningRecurring: Route.make("/planning/recurring"),
  PlanningLoans: Route.make("/planning/loans"),
  Login: Route.make("/login"),
  NotFound: Route.make("/*")
})
