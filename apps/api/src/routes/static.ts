import { Effect, Path, Schema } from "effect"
import { HttpRouter, HttpServerResponse } from "effect/http"

const distDir = new URL("../../../web/dist", import.meta.url).pathname

// A single file name: no separator and no leading dot, so `..` (even
// percent-encoded) can never walk out of the bundle directory.
const AssetName = Schema.String.check(Schema.isPattern(/^[\w-][\w.-]*$/))
const assetParam = HttpRouter.schemaPathParams(Schema.Struct({ name: AssetName }))

const notFound = HttpServerResponse.empty({ status: 404 })

const fileFromDist = (relative: string) =>
  Effect.gen(function*() {
    const path = yield* Path.Path
    return yield* HttpServerResponse.file(path.join(distDir, relative)).pipe(Effect.orElseSucceed(() => notFound))
  })

export const StaticRoutes = HttpRouter.addAll([
  HttpRouter.route("GET", "/client.js", fileFromDist("client.js")),
  HttpRouter.route("GET", "/client.css", fileFromDist("client.css")),
  HttpRouter.route("GET", "/assets/:name", assetParam.pipe(
    Effect.flatMap(({ name }) => fileFromDist(`assets/${name}`)),
    Effect.orElseSucceed(() => notFound)
  ))
])
