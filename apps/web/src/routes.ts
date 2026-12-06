import { Route } from "effect/ui"

export const AppRoute = Route.union({
  Index: Route.make("/"),
  NotFound: Route.make("/*")
})
