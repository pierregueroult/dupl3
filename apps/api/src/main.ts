import { Auth } from "@dupl3/auth"
import { LedgerRegistry } from "@dupl3/ledger"
import { authLayerPg, ledgerRegistryLayerPg, migrations, PgLive } from "@dupl3/store-pg"
import { BunHttpServer, BunRuntime, BunServices } from "@effect/platform-bun"
import { Effect, Layer, Schema } from "effect"
import { HttpRouter, HttpServerResponse } from "effect/http"
import { DomainErrors } from "./errors.ts"
import { pagesLayer } from "./pages.ts"
import { AccountRoutes } from "./routes/accounts.ts"
import { AuthRoutes } from "./routes/auth.ts"
import { EntryRoutes } from "./routes/entries.ts"
import { PlanningRoutes } from "./routes/planning.ts"
import { loadClientAssets, StaticRoutes } from "./routes/static.ts"
import { ProcessDueOnStartup } from "./startup.ts"

const port = Number(process.env.PORT ?? 3000)
// Local by default; set HOST=0.0.0.0 to expose the server on the network.
const hostname = process.env.HOST ?? "127.0.0.1"
const usePostgres = process.env.DUPL3_PG === "1"

const PingRoute = HttpRouter.route(
  "GET",
  "/api/ping",
  HttpServerResponse.schemaJson(Schema.Struct({ message: Schema.String }))({ message: "pong" })
)

// DUPL3_PG=1: PostgreSQL (schema migrated at startup). Otherwise in-memory
// accounts and ledgers, lost on restart.
const Persistence = usePostgres
  ? Layer.unwrap(Effect.gen(function*() {
      yield* migrations
      yield* Effect.log("PostgreSQL schema is up to date")
      return Layer.mergeAll(authLayerPg, ledgerRegistryLayerPg)
    })).pipe(Layer.provide(PgLive))
  : Layer.mergeAll(Auth.layerMemory, LedgerRegistry.layerMemory)

// `pagesLayer` adds a catch-all `GET *`; the API and static routes are more
// specific, so they win.
const Main = HttpRouter.serve(
  Layer.mergeAll(
    DomainErrors,
    HttpRouter.addAll([PingRoute]),
    AuthRoutes,
    AccountRoutes,
    EntryRoutes,
    PlanningRoutes,
    StaticRoutes,
    Layer.unwrap(Effect.map(loadClientAssets, (assets) => pagesLayer(port, assets)))
  )
).pipe(
  Layer.provide(Layer.provideMerge(ProcessDueOnStartup, Persistence)),
  Layer.provide(BunHttpServer.layer({ hostname, port })),
  Layer.provide(BunServices.layer)
)

Layer.launch(Main).pipe(BunRuntime.runMain)
