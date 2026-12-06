import { Schema } from "effect"
import { Amount } from "./Amount.ts"

// A signed amount on one account. Positive is a debit, negative a credit.
export const Posting = Schema.Struct({
  accountId: Schema.String,
  amount: Amount
})
export type Posting = typeof Posting.Type

export const JournalEntry = Schema.Struct({
  id: Schema.String,
  date: Schema.DateFromString,
  description: Schema.String,
  postings: Schema.Array(Posting),
  categoryId: Schema.optional(Schema.String),
  reverses: Schema.optional(Schema.String),
  idempotencyKey: Schema.optional(Schema.String)
})
export type JournalEntry = typeof JournalEntry.Type

export const NewEntry = Schema.Struct({
  date: Schema.DateFromString,
  description: Schema.String,
  postings: Schema.Array(Posting),
  categoryId: Schema.optional(Schema.String),
  reverses: Schema.optional(Schema.String),
  // Client-supplied key: submitting the same operation twice with the same
  // key returns the original entry instead of creating a duplicate.
  idempotencyKey: Schema.optional(Schema.String)
})
export type NewEntry = typeof NewEntry.Type

// An entry whose postings do not sum to zero.
export class UnbalancedEntry extends Schema.TaggedError<UnbalancedEntry>()("UnbalancedEntry", {
  entryId: Schema.String,
  difference: Schema.String
}) {}

// An entry with fewer than two postings cannot be balanced.
export class InvalidEntry extends Schema.TaggedError<InvalidEntry>()("InvalidEntry", {
  entryId: Schema.String,
  reason: Schema.String
}) {}

export class UnknownEntry extends Schema.TaggedError<UnknownEntry>()("UnknownEntry", {
  entryId: Schema.String
}) {}

// A journal entry plus its reconciliation state. Reconciliation is a
// matching state, not a mutation of the immutable entry.
export const EntryStatus = Schema.Struct({
  ...JournalEntry.fields,
  reconciled: Schema.Boolean
})
export type EntryStatus = typeof EntryStatus.Type
