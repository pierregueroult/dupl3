import { Auth } from "@dupl3/auth"
import { LedgerRegistry } from "@dupl3/ledger"
import { Cause, Effect, Layer } from "effect"

// At startup, posts the recurring payments and loan installments that fell
// due while the server was down. One user's failure is logged and does not
// stop the others.
export const ProcessDueOnStartup = Layer.effectDiscard(
  Effect.gen(function*() {
    const auth = yield* Auth
    const registry = yield* LedgerRegistry
    for (const user of yield* auth.listUsers) {
      yield* Effect.gen(function*() {
        const ledger = yield* registry.forUser(user.id)
        const recurring = yield* ledger.processRecurring()
        const loans = yield* ledger.processLoans()
        if (recurring.count > 0 || loans.count > 0) {
          yield* Effect.log(`startup: user ${user.id} posted ${recurring.count} recurring payment(s), ${loans.count} loan installment(s)`)
        }
      }).pipe(
        Effect.catchCause((cause) => Effect.logError(`startup: processing user ${user.id} failed`, Cause.pretty(cause)))
      )
    }
  })
)
