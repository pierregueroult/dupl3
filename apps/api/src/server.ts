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
import { layerHttp } from "effect/ui/html/HtmlServerHttp"

const port = Number(process.env.PORT ?? 3000)

const Pong = Schema.Struct({ message: Schema.String })
const pongJson = HttpServerResponse.schemaJson(Pong)

const PingApi = HttpRouter.addAll([
  HttpRouter.route("GET", "/api/ping", pongJson({ message: "pong" }))
])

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
  HttpRouter.route("GET", "/assets/:name", Effect.gen(function*() {
    const { name } = yield* nameParam
    return yield* fileFromDist(`assets/${name}`)
  }))
])

// The server renders pages without a URL of its own, so its API calls are
// pointed at its own address.
const ApiClient = Layer.effect(
  HttpClient.HttpClient,
  Effect.map(
    HttpClient.HttpClient,
    HttpClient.mapRequest(HttpClientRequest.prependUrl(`http://localhost:${port}`))
  )
).pipe(Layer.provide(FetchHttpClient.layer))

const Pages = layerHttp(App, {
  routes: AppRoute,
  budget: "300 millis",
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
}).pipe(Layer.provide(ApiClient))

// `layerHttp` adds a catch-all `GET *`; the API and static routes are more
// specific, so they win.
const Main = HttpRouter.serve(Layer.mergeAll(PingApi, Static, Pages)).pipe(
  Layer.provide(BunHttpServer.layer({ hostname: "0.0.0.0", port }))
)

Layer.launch(Main).pipe(BunRuntime.runMain)
