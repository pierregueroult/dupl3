import "./styles.css"
import { Effect, Layer } from "effect"
import { FetchHttpClient } from "effect/http"
import { Router } from "effect/ui"
import { BrowserHost, BrowserRouter, HtmlHydrate } from "effect/ui/html"
import { App } from "./App.ts"
import { getToken } from "./api.ts"
import { AppRoute } from "./routes.ts"

const appElement = document.getElementById("app")!
const stateElement = document.getElementById("state")
const token = getToken()

// A server-rendered page carries its state in `#state` and is hydrated;
// a dev page served by Vite is mounted from scratch. Without a session token
// the app starts on the login page.
const Main = Layer.suspend(() => {
  if (stateElement === null) {
    return BrowserHost.mount(App, { route: token === null ? AppRoute.Login() : AppRoute.Index() }, appElement)
  }
  return token !== null
    ? HtmlHydrate.hydrate(App, Router.props(AppRoute), appElement, JSON.parse(stateElement.textContent!))
    : BrowserHost.mount(App, { route: AppRoute.Login() }, appElement)
}).pipe(
  Layer.provide([
    BrowserRouter.layer({ routes: AppRoute }),
    FetchHttpClient.layer
  ])
)

Layer.launch(Main).pipe(Effect.runFork)
