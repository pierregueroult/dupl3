import { Schema } from "effect"
import { Query } from "effect/ui"

export const Note = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  body: Schema.String
})
export type Note = typeof Note.Type

export const NewNote = Schema.Struct({
  title: Schema.String,
  body: Schema.String
})
export type NewNote = typeof NewNote.Type

export class NoteNotFound extends Schema.TaggedError<NoteNotFound>()("NoteNotFound", {
  id: Schema.String
}) {}

// The note exists, or may, but couldn't be loaded: the server failed, the
// network dropped, or the response didn't decode. A retry can fix this, so a
// view must never show it as a missing note.
export class NoteLoadError extends Schema.TaggedError<NoteLoadError>()("NoteLoadError", {
  id: Schema.String,
  reason: Schema.String
}) {}

export class NoteSaveError extends Schema.TaggedError<NoteSaveError>()("NoteSaveError", {
  reason: Schema.String
}) {}

// The invalidation tag every query of notes belongs to. A Command that changes
// a note invalidates the tag, and every query carrying it refetches.
export const NotesTag = Query.Tag("notes")
