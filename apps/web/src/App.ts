import { Schema } from "effect"
import { Head, Router, UiSchema } from "effect/ui"
import { Html, HtmlHead } from "effect/ui/html"
import { NotesIndex } from "./pages/NotesIndex.ts"
import { AppRoute } from "./routes.ts"

export const AppMessage = UiSchema.TaggedEnum({
  ChangedRoute: { route: AppRoute }
})

// The root holds the route. The first one arrives through props and every
// later change arrives as a message, which puts navigation in the message log.
export const App = Html.component({
  name: "App",
  props: Schema.Struct({ route: AppRoute }),
  model: Schema.Struct({ route: AppRoute }),
  message: AppMessage
}).make({
  init: ($) => ({ route: $.props.route }),
  update: {
    ChangedRoute: ($, { route }) => $.evolve({ route })
  },
  subscriptions: ({ model }) => [
    Router.subscription(
      AppRoute,
      model.route,
      (route) => AppMessage.ChangedRoute({ route })
    )
  ],
  head: () => [
    Head.titleTemplate((title) => `${title} · Dupl3`),
    HtmlHead.lang("en")
  ],
  view: (h, { route }) =>
    h.div(
      h.header(
        h.a.attr("href", AppRoute.Index.href()).children("Dupl3")
      ),
      h.main(
        // `match` is exhaustive. Key each page by its path, so a new path
        // mounts a fresh page instead of reusing the old state.
        AppRoute.match(route, {
          Index: (r) => NotesIndex(h, { key: AppRoute.printPath(r) }),
          NotFound: () => h.section(h.h1("Page not found"))
        })
      )
    )
})
