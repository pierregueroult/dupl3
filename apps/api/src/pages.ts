import { App, AppRoute } from "@dupl3/web"
import { Effect, Layer } from "effect"
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http"
import { HtmlServer } from "effect/ui/html"
import { layerHttp } from "effect/ui/html/HtmlServerHttp"

// Server-rendered pages. The renderer has no URL of its own, so its API calls
// are pointed at this server.
export const pagesLayer = (port: number) =>
  layerHttp(App, {
    routes: AppRoute,
    budget: "300 millis",
    document: (page) =>
      `<!doctype html>
<html ${page.htmlAttributes}>
  <head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/client.css">${page.head}</head>
  <body ${page.bodyAttributes}>
    <div id="app">${page.html}</div>
    <script type="application/json" id="state">${HtmlServer.serializeState(page.state)}</script>
    <script type="module" src="/client.js"></script>
  </body>
</html>`
  }).pipe(
    Layer.provide(Layer.effect(
      HttpClient.HttpClient,
      Effect.map(HttpClient.HttpClient, HttpClient.mapRequest(HttpClientRequest.prependUrl(`http://localhost:${port}`)))
    ).pipe(Layer.provide(FetchHttpClient.layer)))
  )
