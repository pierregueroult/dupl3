import { Route } from "effect/ui"

export const AppRoute = Route.union({
  Index: Route.make("/"),
  Login: Route.make("/login"),
  NotFound: Route.make("/*")
})
