import { Effect, FileSystem, Path, Schema } from "effect"
import { HttpRouter, HttpServerResponse } from "effect/http"

const distDir = new URL("../../../web/dist", import.meta.url).pathname

// A single file name: no separator and no leading dot, so `..` (even
// percent-encoded) can never walk out of the bundle directory.
const AssetName = Schema.String.check(Schema.isPattern(/^[\w-][\w.-]*$/))
const assetParam = HttpRouter.schemaPathParams(Schema.Struct({ name: AssetName }))

const notFound = HttpServerResponse.empty({ status: 404 })

// Every file under `assets/` carries a hash of its content in its name: a
// new build gets new names, so a browser may keep each one for good.
const IMMUTABLE = "public, max-age=31536000, immutable"

const assetFromDist = (name: string) =>
  Effect.gen(function*() {
    const path = yield* Path.Path
    return yield* HttpServerResponse.file(path.join(distDir, "assets", name)).pipe(
      Effect.map(HttpServerResponse.setHeader("cache-control", IMMUTABLE)),
      Effect.orElseSucceed(() => notFound)
    )
  })

// The hashed names of the client bundle, from the manifest `vite build`
// writes. Without a build the pages render without script or stylesheet.
export interface ClientAssets {
  readonly script: string | undefined
  readonly styles: ReadonlyArray<string>
}

const Manifest = Schema.Record(
  Schema.String,
  Schema.Struct({ file: Schema.String, isEntry: Schema.optional(Schema.Boolean), css: Schema.optional(Schema.Array(Schema.String)) })
)

export const loadClientAssets = Effect.gen(function*() {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const text = yield* fs.readFileString(path.join(distDir, ".vite", "manifest.json"))
  const manifest = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Manifest))(text)
  const entry = Object.values(manifest).find((chunk) => chunk.isEntry === true)
  return { script: entry && `/${entry.file}`, styles: (entry?.css ?? []).map((file) => `/${file}`) }
}).pipe(
  Effect.catch((error) =>
    Effect.as(
      Effect.logWarning("No client bundle: run `bun run build:web`", String(error)),
      { script: undefined, styles: [] } satisfies ClientAssets
    )
  )
)

const FAVICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#0f5866"/><text x="16" y="23" font-family="-apple-system,Segoe UI,Roboto,sans-serif" font-size="20" font-weight="600" text-anchor="middle" fill="#ffffff">3</text></svg>`

export const StaticRoutes = HttpRouter.addAll([
  HttpRouter.route("GET", "/assets/:name", assetParam.pipe(
    Effect.flatMap(({ name }) => assetFromDist(name)),
    Effect.orElseSucceed(() => notFound)
  )),
  HttpRouter.route(
    "GET",
    "/favicon.svg",
    Effect.succeed(HttpServerResponse.text(FAVICON, {
      contentType: "image/svg+xml",
      headers: { "cache-control": "public, max-age=86400" }
    }))
  )
])
