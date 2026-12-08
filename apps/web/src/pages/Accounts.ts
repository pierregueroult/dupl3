import { AccountType, format as formatAmount } from "@dupl3/ledger"
import { Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Component, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { DoCreateAccount } from "../commands.ts"
import { LoadOverview } from "../queries.ts"

const AccountsMessage = UiSchema.TaggedEnum({
  UpdatedAccountName: { value: Schema.String },
  UpdatedAccountType: { value: AccountType },
  SubmittedAccount: {},
  SucceededAction: { notice: Schema.String },
  FailedAction: { reason: Schema.String }
})

const AccountsModel = Schema.Struct({
  refresh: Schema.Number,
  notice: Schema.NullOr(Schema.String),
  accountName: Schema.String,
  accountType: AccountType
})

const AccountsDef = Html.component({
  name: "Accounts",
  model: AccountsModel,
  message: AccountsMessage,
  queries: {
    overview: {
      query: LoadOverview,
      args: ({ model }) => ({ refresh: model.refresh })
    }
  }
}).make({
  init: () => ({ refresh: 0, notice: null, accountName: "", accountType: "Asset" as const }),
  update: {
    UpdatedAccountName: ($, { value }) => $.evolve({ accountName: value }),
    UpdatedAccountType: ($, { value }) => $.evolve({ accountType: value }),
    SubmittedAccount: ($) =>
      $.run(DoCreateAccount.make({ name: $.model.accountName.trim(), type: $.model.accountType, currency: "EUR" })),
    SucceededAction: ($, { notice }) =>
      $.evolve({ notice, refresh: $.model.refresh + 1, accountName: "" }),
    FailedAction: ($, { reason }) => $.evolve({ notice: `Error: ${reason}` })
  },
  view: (h, model) =>
    h.div(
      h.h1("Accounts"),
      model.notice !== null && h.p.attr("role", "status").children(model.notice),
      AsyncResult.match(h.queries.overview, {
        onInitial: () => h.p("Loading…"),
        onFailure: () => h.p.attr("role", "alert").children("API unreachable."),
        onSuccess: ({ value }) => {
          const balances = new Map(value.balances.map((b) => [b.accountId, formatAmount(b.balance)]))
          return h.ul.attr("aria-label", "Accounts").children(
            value.accounts.map((account) =>
              h.li.key(account.id).children(
                `${account.name} (${account.type}): ${balances.get(account.id) ?? "0"} ${account.currency}`
              )
            )
          )
        }
      }),
      h.h2("New account"),
      h.form.on("submit", AccountsMessage.SubmittedAccount()).children(
        h.input
          .attr("placeholder", "Name (e.g. Checking)")
          .attr("required", "true")
          .value(model.accountName)
          .on("input", ({ value }) => AccountsMessage.UpdatedAccountName({ value })),
        h.select
          .value(model.accountType)
          .on("change", ({ value }) => AccountsMessage.UpdatedAccountType({ value: value as typeof AccountType.Type }))
          .children(...AccountType.literals.map((t) => h.option.attr("value", t).children(t))),
        h.button.disabled(h.isRunning(DoCreateAccount)).children("Create account (EUR)")
      )
    )
})

export const AccountsPage = Component.provide(AccountsDef, [LoadOverview.layer, DoCreateAccount.layer])
