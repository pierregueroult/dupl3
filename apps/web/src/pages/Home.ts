import { Effect, Schema } from "effect"
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http"
import { AsyncResult } from "effect/reactivity"
import { Component, Query, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"

const Pong = Schema.Struct({ message: Schema.String })

class Ping extends Query.Service<Ping>()("app/Ping", {
  args: {},
  success: Pong,
  staleTime: "10 seconds"
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function*() {
      const client = (yield* HttpClient.HttpClient).pipe(
        HttpClient.mapRequestInput(HttpClientRequest.prependUrl("/api")),
        HttpClient.filterStatusOk
      )
      return () =>
        client.get("/ping").pipe(
          Effect.flatMap(HttpClientResponse.schemaBodyJson(Pong)),
          Effect.orDie
        )
    })
  )
}

const HomeMessage = UiSchema.TaggedEnum({
  ReceivedPong: { message: Schema.String }
})

const HomeDef = Html.component({
  name: "Home",
  model: Schema.Struct({}),
  message: HomeMessage,
  queries: {
    pong: {
      query: Ping,
      args: () => ({}),
      onChange: (result) =>
        AsyncResult.isSuccess(result) && !result.waiting
          ? HomeMessage.ReceivedPong({ message: result.value.message })
          : undefined
    }
  }
}).make({
  init: () => ({}),
  update: {
    ReceivedPong: ($) => $.model
  },
  view: (h) =>
    h.div(
      h.h1("Dupl3"),
      AsyncResult.match(h.queries.pong, {
        onInitial: () => h.p("Loading…"),
        onFailure: () => h.p.attr("role", "alert").children("API unreachable."),
        onSuccess: ({ value }) => h.p(`API says: ${value.message}`)
      })
    )
})

// A component provides its own domain Layers.
export const Home = Component.provide(HomeDef, Ping.layer)
