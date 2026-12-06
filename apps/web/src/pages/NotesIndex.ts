import { Note, Notes, NotesTag } from "@dupl3/domain"
import { Effect, Layer, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Command, Component, Query, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"

// Queries cache one entry per args; `toLayer` captures `Notes` at Layer build.
// `CreateNote` invalidates `NotesTag`, so a create refetches the list.
class ListNotes extends Query.Service<ListNotes>()("notes/ListNotes", {
  args: {},
  success: Schema.Array(Note),
  tags: [NotesTag],
  staleTime: "10 seconds"
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function*() {
      const notes = yield* Notes
      return () => notes.list
    })
  )
}

// Messages are facts, verb first in the past tense.
const NotesIndexMessage = UiSchema.TaggedEnum({
  UpdatedTitle: { title: Schema.String },
  UpdatedBody: { body: Schema.String },
  SubmittedNewNote: {},
  CreatedNote: { note: Note },
  FailedCreateNote: { reason: Schema.String }
})

// I/O goes in a `Command.Service`. The body returns this component's
// messages, typed failure included.
class CreateNote extends Command.Service<CreateNote>()("notes/CreateNote", {
  args: { title: Schema.String, body: Schema.String },
  success: NotesIndexMessage,
  invalidates: () => [NotesTag]
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function*() {
      const notes = yield* Notes
      return ({ title, body }) =>
        notes.create({ title, body }).pipe(
          Effect.match({
            onSuccess: (note) => NotesIndexMessage.CreatedNote({ note }),
            onFailure: ({ reason }) => NotesIndexMessage.FailedCreateNote({ reason })
          })
        )
    })
  )
}

const NotesIndexDef = Html.component({
  name: "NotesIndex",
  // Only what the user did lives in the Model. Every fetched value lives in
  // the query results, so there is no copy to keep in sync.
  model: Schema.Struct({ title: Schema.String, body: Schema.String }),
  message: NotesIndexMessage,
  queries: {
    notes: {
      query: ListNotes,
      args: () => ({})
    }
  }
}).make({
  init: () => ({ title: "", body: "" }),
  update: {
    UpdatedTitle: ($, { title }) => $.evolve({ title }),
    UpdatedBody: ($, { body }) => $.evolve({ body }),
    // `.run` issues a Command as data; its result comes back as `CreatedNote`.
    SubmittedNewNote: ($) =>
      $.evolve({ title: "", body: "" }).run(
        CreateNote.make({ title: $.model.title, body: $.model.body })
      ),
    CreatedNote: ($) => $.model,
    FailedCreateNote: ($) => $.model
  },
  view: (h, model) =>
    h.div(
      h.h1("Notes"),
      h.form.on("submit", NotesIndexMessage.SubmittedNewNote()).children(
        h.input
          .attr("placeholder", "Title")
          .value(model.title)
          .on("input", ({ value }) => NotesIndexMessage.UpdatedTitle({ title: value })),
        h.textarea
          .attr("placeholder", "Body")
          .value(model.body)
          .on("input", ({ value }) => NotesIndexMessage.UpdatedBody({ body: value })),
        h.button.disabled(h.isRunning(CreateNote)).children("Add note")
      ),
      AsyncResult.match(h.queries.notes, {
        onInitial: () => h.p("Loading…"),
        onFailure: () => h.p.attr("role", "alert").children("Couldn't load notes."),
        onSuccess: ({ value }) =>
          h.ul.attr("aria-label", "Notes").children(
            value.map((note) => h.li.key(note.id).children(note.title))
          )
      })
    )
})

// A component provides its own domain Layers.
export const NotesIndex = Component.provide(NotesIndexDef, [
  CreateNote.layer.pipe(Layer.provide(Notes.layerHttp)),
  ListNotes.layer.pipe(Layer.provide(Notes.layerHttp))
])
