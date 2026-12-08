import { Schema } from "effect"
import { Command, UiSchema } from "effect/ui"
import type { MutationMessage } from "./commands.ts"

// What an action answered, shown next to the part of the page that asked
// (a form, a table), not at the top of a page the user may have scrolled.
export const Feedback = Schema.Struct({
  area: Schema.String,
  text: Schema.String,
  failed: Schema.Boolean
})
export type Feedback = typeof Feedback.Type

export const FeedbackMessage = UiSchema.TaggedEnum({
  Answered: { feedback: Feedback }
})

export const failure = (area: string, text: string): Feedback => ({ area, text, failed: true })

export const success = (area: string, text: string): Feedback => ({ area, text, failed: false })

// Routes the answer of a mutation to an area of the page.
export const answerIn = (area: string) =>
  Command.map((message: typeof MutationMessage.Type) =>
    FeedbackMessage.Answered({
      feedback: message._tag === "SucceededAction" ? success(area, message.notice) : failure(area, message.reason)
    })
  )
