import { Effect, Schema } from "effect"
import { Command, Component, Head, Router, UiSchema } from "effect/ui"
import { Html, HtmlHead } from "effect/ui/html"
import { clearToken, makeApi } from "./api.ts"
import { AccountsPage } from "./pages/Accounts.ts"
import { Home } from "./pages/Home.ts"
import { LoginPage } from "./pages/Login.ts"
import { TransactionsPage } from "./pages/Transactions.ts"
import { AppRoute } from "./routes.ts"

const Nav = Router.navigable(AppRoute)

export const AppMessage = UiSchema.TaggedEnum({
  ChangedRoute: { route: AppRoute },
  ClickedLogOut: {},
  LoggedOut: {}
})

// Ends the session on the server (best effort) and forgets the token.
class DoLogOut extends Command.Service<DoLogOut>()("app/DoLogOut", {
  args: {},
  success: AppMessage
}) {
  static readonly layer = this.toLayer(Effect.map(makeApi, (api) => () =>
    api.postEmpty("/auth/logout").pipe(
      Effect.ignore,
      Effect.andThen(Effect.sync(clearToken)),
      Effect.as(AppMessage.LoggedOut())
    )))
}

const AppDef = Html.component({
  name: "App",
  props: Schema.Struct({ route: AppRoute }),
  model: Schema.Struct({ route: AppRoute }),
  message: AppMessage
}).make({
  init: ($) => ({ route: $.props.route }),
  update: {
    ChangedRoute: ($, { route }) => $.evolve({ route }),
    ClickedLogOut: ($) => $.run(DoLogOut.make({})),
    LoggedOut: ($) => $.run(Nav.Login.push().pipe(Command.asNoop))
  },
  subscriptions: ({ model }) => [
    Router.subscription(AppRoute, model.route, (route) => AppMessage.ChangedRoute({ route }))
  ],
  head: () => [
    Head.titleTemplate((title) => `${title} · Dupl3`),
    HtmlHead.lang("en")
  ],
  view: (h, { route }) =>
    h.div(
      route._tag !== "Login" && h.header(
        h.nav.attr("aria-label", "Main").children(
          h.a.attr("href", AppRoute.Index.href()).children("Dupl3"),
          " · ",
          h.a.attr("href", AppRoute.Accounts.href()).children("Accounts"),
          " · ",
          h.a.attr("href", AppRoute.Transactions.href()).children("Transactions"),
          " · ",
          h.button.attr("type", "button").on("click", AppMessage.ClickedLogOut()).children("Log out")
        )
      ),
      h.main(
        AppRoute.match(route, {
          Index: (r) => Home(h, { key: AppRoute.printPath(r) }),
          Accounts: (r) => AccountsPage(h, { key: AppRoute.printPath(r) }),
          Transactions: (r) => TransactionsPage(h, { key: AppRoute.printPath(r) }),
          Login: (r) => LoginPage(h, { key: AppRoute.printPath(r) }),
          NotFound: () => h.section(h.h1("Page not found"))
        })
      )
    )
})

export const App = Component.provide(AppDef, DoLogOut.layer)
