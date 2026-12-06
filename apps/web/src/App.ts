import { Schema } from "effect"
import { Head, Router, UiSchema } from "effect/ui"
import { Html, HtmlHead } from "effect/ui/html"
import { Home } from "./pages/Home.ts"
import { AccountsPage } from "./pages/Accounts.ts"
import { TransactionsPage } from "./pages/Transactions.ts"
import { LoginPage } from "./pages/Login.ts"
import { AppRoute } from "./routes.ts"

export const AppMessage = UiSchema.TaggedEnum({
  ChangedRoute: { route: AppRoute }
})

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
    Router.subscription(AppRoute, model.route, (route) => AppMessage.ChangedRoute({ route }))
  ],
  head: () => [
    Head.titleTemplate((title) => `${title} · Dupl3`),
    HtmlHead.lang("en")
  ],
  view: (h, { route }) =>
    h.div(
      h.header(
        h.a.attr("href", AppRoute.Index.href()).children("Dupl3"),
        " · ",
        h.a.attr("href", AppRoute.Accounts.href()).children("Accounts"),
        " · ",
        h.a.attr("href", AppRoute.Transactions.href()).children("Transactions")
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
