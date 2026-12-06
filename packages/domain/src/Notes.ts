import { Context, Effect, Layer, Ref, Schema } from "effect"
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http"
import { Note, NewNote, NoteLoadError, NoteNotFound, NoteSaveError } from "./Note.ts"

// All of the app's I/O goes through this service. Commands and queries capture
// it, so a component's `update` and `view` never name it.
export class Notes extends Context.Service<Notes, {
  readonly list: Effect.Effect<ReadonlyArray<Note>>
  readonly get: (id: string) => Effect.Effect<Note, NoteNotFound | NoteLoadError>
  readonly create: (input: NewNote) => Effect.Effect<Note, NoteSaveError>
  readonly remove: (id: string) => Effect.Effect<void, NoteNotFound | NoteLoadError>
}>()("dupl3/Notes") {
  // The app's HTTP implementation, which calls its own JSON API. It requires
  // only an `HttpClient`: `FetchHttpClient` in the browser, a client that
  // reaches the API on the server, a fake in tests.
  static readonly layerHttp = Layer.effect(
    Notes,
    Effect.gen(function*() {
      const api = (yield* HttpClient.HttpClient).pipe(
        // `mapRequestInput` runs before the provided client's own request
        // transforms, so one that adds a base URL sees `/api/notes`.
        HttpClient.mapRequestInput(HttpClientRequest.prependUrl("/api"))
      )
      const client = HttpClient.filterStatusOk(api)

      // Ids are user data. Encode each as one path segment.
      const notePath = (id: string) => `/notes/${encodeURIComponent(id)}`

      const list = client.get("/notes").pipe(
        Effect.flatMap(HttpClientResponse.schemaBodyJson(Schema.Array(Note))),
        // The list has no typed error, so a failure is a defect and fails
        // the component that queries it.
        Effect.orDie
      )

      // Only a 404 means the note doesn't exist. Every other failure is a
      // load error, so the page can offer to try again instead of saying the
      // note is gone.
      const get = Effect.fnUntraced(function*(id: string) {
        const response = yield* api.get(notePath(id)).pipe(
          Effect.mapError((error) => new NoteLoadError({ id, reason: error.message }))
        )
        if (response.status === 404) {
          return yield* new NoteNotFound({ id })
        }
        return yield* HttpClientResponse.filterStatusOk(response).pipe(
          Effect.flatMap(HttpClientResponse.schemaBodyJson(Note)),
          Effect.mapError((error) => new NoteLoadError({ id, reason: error.message }))
        )
      })

      const create = (input: NewNote) =>
        HttpClientRequest.post("/notes").pipe(
          HttpClientRequest.bodyJsonUnsafe(input),
          client.execute,
          Effect.flatMap(HttpClientResponse.schemaBodyJson(Note)),
          Effect.mapError((cause) => new NoteSaveError({ reason: cause.message }))
        )

      const remove = Effect.fnUntraced(function*(id: string) {
        const response = yield* api.del(notePath(id)).pipe(
          Effect.mapError((error) => new NoteLoadError({ id, reason: error.message }))
        )
        if (response.status === 404) {
          return yield* new NoteNotFound({ id })
        }
        return yield* HttpClientResponse.filterStatusOk(response).pipe(
          Effect.mapError((error) => new NoteLoadError({ id, reason: error.message })),
          Effect.asVoid
        )
      })

      return Notes.of({ list, get, create, remove })
    })
  )

  // The server's in-memory implementation, provided per request.
  static readonly layerMemory = Layer.effect(
    Notes,
    Effect.gen(function*() {
      const store = yield* Ref.make(new Map<string, Note>())

      const list = Ref.get(store).pipe(
        Effect.map((map) => [...map.values()].sort((a, b) => a.title.localeCompare(b.title)))
      )

      const get = (id: string) =>
        Ref.get(store).pipe(
          Effect.flatMap((map) => {
            const note = map.get(id)
            return note === undefined ? Effect.fail(new NoteNotFound({ id })) : Effect.succeed(note)
          })
        )

      const create = (input: NewNote) =>
        Effect.sync((): Note => ({ id: crypto.randomUUID(), title: input.title, body: input.body })).pipe(
          Effect.tap((note) => Ref.update(store, (map) => new Map(map).set(note.id, note)))
        )

      const remove = (id: string) =>
        Ref.get(store).pipe(
          Effect.flatMap((map) =>
            map.has(id)
              ? Ref.update(store, (m) => {
                  const next = new Map(m)
                  next.delete(id)
                  return next
                })
              : Effect.fail(new NoteNotFound({ id }))
          )
        )

      return Notes.of({ list, get, create, remove })
    })
  )
}
