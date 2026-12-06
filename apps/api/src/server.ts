import { App, AppRoute } from "@dupl3/web"
import { BunHttpServer, BunRuntime } from "@effect/platform-bun"
import { Effect, Layer, Path, Schema } from "effect"
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  HttpRouter,
  HttpServerResponse
} from "effect/http"
import { HtmlServer } from "effect/ui/html"
// `layerHttp` has its own entry point so a browser bundle that imports
// `effect/ui/html` never pulls in the HTTP server modules.
import { layerHttp } from "effect/ui/html/HtmlServerHttp"

const port = Number(process.env.PORT ?? 3000)

// --- JSON API ---------------------------------------------------------------

const Pong = Schema.Struct({ message: Schema.String })
const pongJson = HttpServerResponse.schemaJson(Pong)

const PingApi = HttpRouter.addAll([
  HttpRouter.route("GET", "/api/ping", pongJson({ message: "pong" }))
])

// --- Static client bundle (production) --------------------------------------

const distDir = new URL("../../web/dist", import.meta.url).pathname

const fileFromDist = (name: string) =>
  Effect.gen(function*() {
    const path = yield* Path.Path
    return yield* HttpServerResponse.file(path.join(distDir, name)).pipe(
      Effect.orElseSucceed(() => HttpServerResponse.empty({ status: 404 }))
    )
  })

const nameParam = HttpRouter.schemaPathParams(Schema.Struct({ name: Schema.String }))

const Static = HttpRouter.addAll([
  HttpRouter.route("GET", "/client.js", fileFromDist("client.js")),
  HttpRouter.route(
    "GET",
    "/assets/:name",
    Effect.gen(function*() {
      const { name } = yield* nameParam
      return yield* fileFromDist(`assets/${name}`)
    })
  )
])

// --- Server-rendered pages ---------------------------------------------------

// The server renders the same `App` the browser mounts. The browser resolves
// the API's relative `/api` URLs against the page; the server has no page, so
// point the client at the server's own address.
const ApiClient = Layer.effect(
  HttpClient.HttpClient,
  Effect.map(
    HttpClient.HttpClient,
    HttpClient.mapRequest(HttpClientRequest.prependUrl(`http://localhost:${port}`))
  )
).pipe(Layer.provide(FetchHttpClient.layer))

// Only queries fetch on the server. Commands, other Subscriptions and
// `onMount` wait for the browser, so data that must be in the first HTML has
// to come from a component's `queries`.
const Pages = layerHttp(App, {
  routes: AppRoute,
  // One deadline for the whole render. Whatever misses it renders its loading
  // state and the browser fetches it after hydration.
  budget: "300 millis",
  // Embed the state with `serializeState`, never `JSON.stringify`, and treat
  // it as public: it holds every settled query.
  document: (page) =>
    `<!doctype html>
<html ${page.htmlAttributes}>
  <head><meta charset="utf-8">${page.head}</head>
  <body ${page.bodyAttributes}>
    <div id="app">${page.html}</div>
    <script type="application/json" id="state">${HtmlServer.serializeState(page.state)}</script>
    <script type="module" src="/client.js"></script>
  </body>
</html>`
}).pipe(
  // Services provided here are built once and shared by every request.
  Layer.provide(ApiClient)
)

// `layerHttp` adds a `GET *` route, and the router prefers the API's and the
// static files' more specific paths.
const Main = HttpRouter.serve(Layer.mergeAll(PingApi, Static, Pages)).pipe(
  Layer.provide(BunHttpServer.layer({ hostname: "0.0.0.0", port }))
)

Layer.launch(Main).pipe(BunRuntime.runMain)
