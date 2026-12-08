import { AccountType, type Amount, isNegative, negate, zero } from "@dupl3/ledger"
import { Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Component, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { DoCreateAccount } from "../commands.ts"
import { formatMoney } from "../money.ts"
import { LoadOverview } from "../queries.ts"
import { ui } from "../ui.ts"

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
    h.div.class(ui.page).children(
      h.header.class("flex flex-col gap-1").children(
        h.h1.class(ui.pageTitle).children("Accounts"),
        h.p.class(ui.pageLead).children("Bank accounts, debts, and the income and expense accounts behind your categories.")
      ),
      model.notice !== null &&
        h.p.class(model.notice.startsWith("Error") ? ui.errorNotice : ui.notice).attr("role", "status").children(model.notice),
      h.div.class("grid grid-cols-1 items-start gap-4 lg:grid-cols-3").children(
        h.section.class(ui.panel, "lg:col-span-2").children(
          h.h2.class(ui.panelTitle).children("All accounts"),
          AsyncResult.match(h.queries.overview, {
            onInitial: () => h.p.class(ui.empty).children("Loading…"),
            onFailure: () => h.p.class(ui.errorNotice).attr("role", "alert").children("Accounts could not be loaded. Reload the page to try again."),
            onSuccess: ({ value }) => {
              if (value.accounts.length === 0) return h.p.class(ui.empty).children("No accounts yet. Create your first one.")
              const balances = new Map(value.balances.map((b) => [b.accountId, b.balance]))
              return h.div.class("-mx-5 overflow-x-auto").children(
                h.table.class(ui.table).children(
                  h.thead(h.tr(
                    h.th.class(ui.headCell, "pl-5").attr("scope", "col").children("Name"),
                    h.th.class(ui.headCell).attr("scope", "col").children("Type"),
                    h.th.class(ui.headNum, "pr-5").attr("scope", "col").children("Balance")
                  )),
                  h.tbody(sortedAccounts(value.accounts).map((account) => {
                    const balance = naturalBalance(account.type, balances.get(account.id) ?? zero)
                    return h.tr.key(account.id).children(
                      h.th.class(ui.cell, "pl-5 text-left font-medium").attr("scope", "row").children(account.name),
                      h.td.class(ui.cell, "text-muted").children(typeLabels[account.type]),
                      h.td.class(ui.numCell, "pr-5", isNegative(balance) ? "text-loss" : "text-ink").children(
                        `${formatMoney(balance)} ${account.currency === "EUR" ? "€" : account.currency}`
                      )
                    )
                  }))
                )
              )
            }
          })
        ),
        h.section.class(ui.panel).children(
          h.h2.class(ui.panelTitle).children("New account"),
          h.form.class("flex flex-col gap-4").on("submit", AccountsMessage.SubmittedAccount()).children(
            h.label.class(ui.label).children(
              "Name",
              h.input
                .class(ui.field)
                .attr("placeholder", "Checking")
                .attr("required", "true")
                .value(model.accountName)
                .on("input", ({ value }) => AccountsMessage.UpdatedAccountName({ value }))
            ),
            h.label.class(ui.label).children(
              "Type",
              h.select
                .class(ui.field)
                .value(model.accountType)
                .on("change", ({ value }) => AccountsMessage.UpdatedAccountType({ value: value as typeof AccountType.Type }))
                .children(...AccountType.literals.map((t) => h.option.attr("value", t).children(typeLabels[t])))
            ),
            h.button.class(ui.primaryButton).disabled(h.isRunning(DoCreateAccount)).children("Create account")
          )
        )
      )
    )
})

export const AccountsPage = Component.provide(AccountsDef, [LoadOverview.layer, DoCreateAccount.layer])
