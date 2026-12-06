import { Route } from "effect/ui"

// A route union is a `Schema.TaggedUnion` with a parser and a printer that
// agree. Always build URLs with `print`, never by hand.
export const AppRoute = Route.union({
  Index: Route.make("/"),
  NotFound: Route.make("/*")
})
