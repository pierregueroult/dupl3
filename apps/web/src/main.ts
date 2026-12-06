import { Effect, Layer } from "effect"
import { FetchHttpClient } from "effect/http"
import { Router } from "effect/ui"
import { BrowserHost, BrowserRouter, HtmlHydrate } from "effect/ui/html"
import { App } from "./App.ts"
import { AppRoute } from "./routes.ts"

// One entry for both hosts: a server-rendered page carries its state in
// `#state` and is hydrated; a dev page served by Vite is mounted from scratch.
const appElement = document.getElementById("app")!
const stateElement = document.getElementById("state")

const Main = Layer.suspend(() =>
  stateElement === null
    ? BrowserHost.mount(App, { route: AppRoute.Index() }, appElement)
    : HtmlHydrate.hydrate(
        App,
        Router.props(AppRoute),
        appElement,
        JSON.parse(stateElement.textContent!)
      )
).pipe(
  Layer.provide([
    BrowserRouter.layer({ routes: AppRoute }),
    FetchHttpClient.layer
  ])
)

Layer.launch(Main).pipe(Effect.runFork)
