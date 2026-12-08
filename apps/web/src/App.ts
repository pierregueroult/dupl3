import { Effect, Schema } from "effect"
import { Command, Component, Head, Router, UiSchema } from "effect/ui"
import { Html, HtmlHead } from "effect/ui/html"
import { clearToken, makeApi } from "./api.ts"
import { AccountsPage } from "./pages/Accounts.ts"
import { Dashboard } from "./pages/Dashboard.ts"
import { LoginPage } from "./pages/Login.ts"
import { PlanningPage } from "./pages/Planning.ts"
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

const navLink = <M>(h: Html.H<M>, href: string, label: string, current: boolean) =>
  h.a
    .class(
      "rounded-md px-3 py-2 text-sm font-medium text-muted hover:bg-sunken hover:text-ink",
      "aria-[current=page]:bg-accent-soft aria-[current=page]:text-accent"
    )
    .attr("href", href)
    .attr("aria-current", current ? "page" : undefined)
    .children(label)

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
  view: (h, { route }) => {
    const content = AppRoute.match(route, {
      Index: (r) => Dashboard(h, { key: AppRoute.printPath(r) }),
      Accounts: (r) => AccountsPage(h, { key: AppRoute.printPath(r) }),
      Transactions: (r) => TransactionsPage(h, { key: AppRoute.printPath(r) }),
      Planning: (r) => PlanningPage(h, { key: AppRoute.printPath(r), props: { tab: "categories" } }),
      PlanningBudgets: (r) => PlanningPage(h, { key: AppRoute.printPath(r), props: { tab: "budgets" } }),
      PlanningRecurring: (r) => PlanningPage(h, { key: AppRoute.printPath(r), props: { tab: "recurring" } }),
      PlanningLoans: (r) => PlanningPage(h, { key: AppRoute.printPath(r), props: { tab: "loans" } }),
      Login: (r) => LoginPage(h, { key: AppRoute.printPath(r) }),
      NotFound: () => h.section(h.h1.class("text-2xl font-semibold").children("Page not found"))
    })
    if (route._tag === "Login") return h.main.class("min-h-screen").children(content)
    return h.div.class("min-h-screen lg:flex").children(
      h.header.class(
        "flex flex-col gap-3 border-b border-line bg-surface px-4 py-3",
        "lg:sticky lg:top-0 lg:h-screen lg:w-60 lg:shrink-0 lg:gap-6 lg:border-r lg:border-b-0 lg:px-4 lg:py-6"
      ).children(
        h.div.class("flex items-center justify-between gap-4 lg:px-3").children(
          h.a.class("text-lg font-semibold tracking-tight text-ink").attr("href", AppRoute.Index.href()).children(
            "dupl",
            h.span.class("text-accent").children("3")
          ),
          h.button
            .class("text-sm text-muted hover:text-ink lg:hidden")
            .attr("type", "button")
            .on("click", AppMessage.ClickedLogOut())
            .children("Log out")
        ),
        h.nav.class("flex gap-1 overflow-x-auto lg:flex-1 lg:flex-col").attr("aria-label", "Main").children(
          navLink(h, AppRoute.Index.href(), "Overview", route._tag === "Index"),
          navLink(h, AppRoute.Accounts.href(), "Accounts", route._tag === "Accounts"),
          navLink(h, AppRoute.Transactions.href(), "Transactions", route._tag === "Transactions"),
          navLink(h, AppRoute.Planning.href(), "Planning", route._tag.startsWith("Planning"))
        ),
        h.button
          .class("hidden rounded-md px-3 py-2 text-left text-sm text-muted hover:bg-sunken hover:text-ink lg:block")
          .attr("type", "button")
          .on("click", AppMessage.ClickedLogOut())
          .children("Log out")
      ),
      h.main.class("mx-auto w-full max-w-6xl px-4 py-6 sm:px-8 sm:py-8").children(content)
    )
  }
})

export const App = Component.provide(AppDef, DoLogOut.layer)
