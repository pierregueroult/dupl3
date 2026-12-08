import { Schema } from "effect"
import { Label } from "./Label.ts"

// "A description containing `pattern` belongs to `categoryId`." Rules fill
// in the category of imported rows that have none, and the entry form
// suggests the category the same way.
export const CategoryRule = Schema.Struct({
  id: Schema.String,
  pattern: Schema.String,
  categoryId: Schema.String
})
export type CategoryRule = typeof CategoryRule.Type

export const NewCategoryRule = Schema.Struct({
  pattern: Label,
  categoryId: Schema.String
})
export type NewCategoryRule = typeof NewCategoryRule.Type

export class UnknownRule extends Schema.TaggedError<UnknownRule>()("UnknownRule", {
  ruleId: Schema.String
}) {}

export class InvalidRule extends Schema.TaggedError<InvalidRule>()("InvalidRule", {
  reason: Schema.String
}) {}

// Shorter patterns would match nearly every description.
export const MIN_PATTERN_LENGTH = 3

// Descriptions and patterns compare without case, accents or repeated
// spaces: "Café  du Port" matches "CAFE DU PORT".
export const matchKey = (text: string): string =>
  text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim()

// Finds, for a description, the rule whose pattern it contains; when several
// do, the longest pattern wins (the most specific), then the first in key
// order. Pattern keys are computed once, for matching many descriptions.
export const ruleMatcher = <R extends CategoryRule>(rules: ReadonlyArray<R>): (description: string) => R | undefined => {
  const keyed = rules
    .map((rule) => ({ rule, key: matchKey(rule.pattern) }))
    .filter(({ key }) => key !== "")
    .sort((a, b) => b.key.length - a.key.length || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
  return (description) => {
    const text = matchKey(description)
    return keyed.find(({ key }) => text.includes(key))?.rule
  }
}
