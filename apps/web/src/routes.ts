import { Route } from "effect/ui"

export const AppRoute = Route.union({
  Index: Route.make("/"),
  Accounts: Route.make("/accounts"),
  Transactions: Route.make("/transactions"),
  Login: Route.make("/login"),
  NotFound: Route.make("/*")
})
