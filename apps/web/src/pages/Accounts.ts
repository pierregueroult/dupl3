import { AccountType, type Amount, isNegative, negate, zero } from "@dupl3/ledger"
import { Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Component, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { DoCreateAccount } from "../commands.ts"
import { Feedback, answerIn } from "../feedback.ts"
import { LoadOverview } from "../queries.ts"
import { ui } from "../ui.ts"
import { viewKit } from "../view.ts"

const typeOrder: ReadonlyArray<typeof AccountType.Type> = ["Asset", "Liability", "Income", "Expense", "Equity"]

const sortedAccounts = <A extends { readonly name: string; readonly type: typeof AccountType.Type }>(accounts: ReadonlyArray<A>) =>
  [...accounts].sort((a, b) => typeOrder.indexOf(a.type) - typeOrder.indexOf(b.type) || a.name.localeCompare(b.name))

// Balances in the sign people read: what a debt still owes, what an income
// brought in. Debit-normal accounts keep the ledger sign.
const naturalBalance = (type: typeof AccountType.Type, balance: Amount): Amount =>
  type === "Liability" || type === "Income" || type === "Equity" ? negate(balance) : balance

const typeLabels: Record<typeof AccountType.Type, string> = {
  Asset: "Bank account",
  Liability: "Debt",
  Income: "Income",
  Expense: "Expense",
  Equity: "Opening balance"
}

const AccountsMessage = UiSchema.TaggedEnum({
  UpdatedAccountName: { value: Schema.String },
  UpdatedAccountType: { value: AccountType },
  SubmittedAccount: {},
  Answered: { feedback: Feedback }
})

const AccountsModel = Schema.Struct({
  refresh: Schema.Number,
  feedback: Schema.NullOr(Feedback),
  accountName: Schema.String,
  accountType: AccountType
})

const Area = { account: "account" } as const

const AccountsDef = Html.component({
  name: "Accounts",
  model: AccountsModel,
  message: AccountsMessage,
  queries: {
    overview: { query: LoadOverview, args: ({ model }) => ({ refresh: model.refresh }) }
  }
}).make({
  init: () => ({ refresh: 0, feedback: null, accountName: "", accountType: "Asset" as const }),
  update: {
    UpdatedAccountName: ($, { value }) => $.evolve({ accountName: value }),
    UpdatedAccountType: ($, { value }) => $.evolve({ accountType: value }),
    SubmittedAccount: ($) =>
      $.run(
        DoCreateAccount.make({ name: $.model.accountName.trim(), type: $.model.accountType, currency: "EUR" }).pipe(
          answerIn(Area.account)
        )
      ),
    Answered: ($, { feedback }) =>
      feedback.failed ? $.evolve({ feedback }) : $.evolve({ feedback, refresh: $.model.refresh + 1, accountName: "" })
  },
  view: (h, model) => {
    const kit = viewKit(h)
    return h.div.class(ui.page).children(
      kit.pageHeader("Accounts", "Bank accounts, debts, and the income and expense accounts behind your categories."),
      h.div.class("grid grid-cols-1 items-start gap-4 lg:grid-cols-3").children(
        kit.panel(
          "All accounts",
          undefined,
          "lg:col-span-2",
          AsyncResult.match(h.queries.overview, {
            onInitial: kit.loading,
            onFailure: () => kit.loadFailed("Accounts"),
            onSuccess: ({ value }) => {
              if (value.accounts.length === 0) return kit.empty("No accounts yet. Start with the bank account your salary lands on.")
              const balances = new Map(value.balances.map((b) => [b.accountId, b.balance]))
              return kit.table(
                [{ label: "Name" }, { label: "Type" }, { label: "Balance", numeric: true }],
                sortedAccounts(value.accounts).map((account) => {
                  const balance = naturalBalance(account.type, balances.get(account.id) ?? zero)
                  return h.tr.key(account.id).children(
                    h.th.class(ui.cell, "pl-5 text-left font-medium").attr("scope", "row").children(account.name),
                    h.td.class(ui.cell, "text-muted").children(typeLabels[account.type]),
                    h.td.class(ui.numCell, "pr-5", isNegative(balance) ? "text-loss" : "text-ink").children(kit.money(balance))
                  )
                })
              )
            }
          })
        ),
        kit.panel(
          "New account",
          undefined,
          false,
          h.form.class("flex flex-col gap-4").on("submit", AccountsMessage.SubmittedAccount()).children(
            kit.field(
              "Name",
              kit.textInput(model.accountName, (value) => AccountsMessage.UpdatedAccountName({ value }), { placeholder: "Checking" })
            ),
            kit.field(
              "Type",
              kit.select(
                model.accountType,
                (value) => AccountsMessage.UpdatedAccountType({ value: AccountType.literals.find((t) => t === value) ?? "Asset" }),
                AccountType.literals.map((t) => ({ value: t, label: typeLabels[t] }))
              )
            ),
            kit.submitRow("Create account", h.isRunning(DoCreateAccount), model.feedback, Area.account)
          )
        )
      )
    )
  }
})

export const AccountsPage = Component.provide(AccountsDef, [LoadOverview.layer, DoCreateAccount.layer])
