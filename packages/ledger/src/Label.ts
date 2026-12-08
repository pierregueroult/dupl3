import { Schema } from "effect"

// User-supplied names and descriptions: trimmed, non-empty and bounded, so an
// empty account name or a megabyte-long description never reaches storage.
export const MAX_LABEL_LENGTH = 200

export const Label = Schema.String.check(
  Schema.isTrimmed(),
  Schema.isNonEmpty(),
  Schema.isMaxLength(MAX_LABEL_LENGTH)
)
export type Label = typeof Label.Type
