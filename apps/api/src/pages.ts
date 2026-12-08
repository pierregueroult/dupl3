import { App, AppRoute } from "@dupl3/web"
import { Effect, Layer } from "effect"
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http"
import { HtmlServer } from "effect/ui/html"
import { layerHttp } from "effect/ui/html/HtmlServerHttp"
import type { ClientAssets } from "./routes/static.ts"

const attribute = (value: string) => value.replace(/&/g, "&amp;").replace(/"/g, "&quot;")

// Server-rendered pages, linking the hashed client bundle. The renderer has
// no URL of its own, so its API calls are pointed at this server.
export const pagesLayer = (port: number, assets: ClientAssets) =>
  layerHttp(App, {
    routes: AppRoute,
    budget: "300 millis",
    document: (page) =>
      `<!doctype html>
<html ${page.htmlAttributes}>
  <head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="icon" href="/favicon.svg" type="image/svg+xml">${assets.styles.map((href) => `<link rel="stylesheet" href="${attribute(href)}">`).join("")}${page.head}</head>
  <body ${page.bodyAttributes}>
    <div id="app">${page.html}</div>
    <script type="application/json" id="state">${HtmlServer.serializeState(page.state)}</script>
    ${assets.script === undefined ? "" : `<script type="module" src="${attribute(assets.script)}"></script>`}
  </body>
</html>`
  }).pipe(
    Layer.provide(Layer.effect(
      HttpClient.HttpClient,
      Effect.map(HttpClient.HttpClient, HttpClient.mapRequest(HttpClientRequest.prependUrl(`http://localhost:${port}`)))
    ).pipe(Layer.provide(FetchHttpClient.layer)))
  )
