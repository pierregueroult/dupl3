import { type Account, type Amount, isNegative } from "@dupl3/ledger"
import { Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Component, UiSchema, type View } from "effect/ui"
import { Html } from "effect/ui/html"
import {
  DoAddRecurring,
  DoCreateCategory,
  DoCreateLoan,
  DoRemoveBudget,
  DoRemoveRule,
  DoSetBudget,
  DoSetRule,
  DoStopRecurring
} from "../commands.ts"
import { loanView } from "../dashboardData.ts"
import { normalizeAmount } from "../entryForm.ts"
import { formatMoney } from "../money.ts"
import { parseDayOfMonth, parseLoanMonths, percentToRate, ratePercent } from "../planningForm.ts"
import { LoadBudgets, LoadCategories, LoadLoans, LoadOverview, LoadRecurring, LoadRules, currentMonth } from "../queries.ts"
import { ui } from "../ui.ts"

const Field = Schema.Literals([
  "categoryName",
  "categoryKind",
  "budgetCategoryId",
  "budgetAmount",
  "rulePattern",
  "ruleCategoryId",
  "recurringDescription",
  "recurringDirection",
  "recurringAmount",
  "recurringAccountId",
  "recurringCategoryId",
  "recurringDay",
  "loanName",
  "loanPrincipal",
  "loanRate",
  "loanMonths",
  "loanAccountId"
])
type Field = typeof Field.Type

const PlanningMessage = UiSchema.TaggedEnum({
  EditedField: { field: Field, value: Schema.String },
  SubmittedCategory: {},
  SubmittedBudget: {},
  RemovedBudget: { budgetId: Schema.String },
  SubmittedRule: {},
  RemovedRule: { ruleId: Schema.String },
  SubmittedRecurring: {},
  StoppedRecurring: { recurringId: Schema.String },
  SubmittedLoan: {},
  SucceededAction: { notice: Schema.String },
  FailedAction: { reason: Schema.String }
})
type PlanningMessage = typeof PlanningMessage.Type

const PlanningModel = Schema.Struct({
  refresh: Schema.Number,
  notice: Schema.NullOr(Schema.String),
  categoryName: Schema.String,
  categoryKind: Schema.String,
  budgetCategoryId: Schema.String,
  budgetAmount: Schema.String,
  rulePattern: Schema.String,
  ruleCategoryId: Schema.String,
  recurringDescription: Schema.String,
  recurringDirection: Schema.String,
  recurringAmount: Schema.String,
  recurringAccountId: Schema.String,
  recurringCategoryId: Schema.String,
  recurringDay: Schema.String,
  loanName: Schema.String,
  loanPrincipal: Schema.String,
  loanRate: Schema.String,
  loanMonths: Schema.String,
  loanAccountId: Schema.String
})

const dayName = (date: Date): string =>
  date.toLocaleString("en", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })

const PlanningDef = Html.component({
  name: "Planning",
  model: PlanningModel,
  message: PlanningMessage,
  queries: {
    overview: { query: LoadOverview, args: ({ model }) => ({ refresh: model.refresh }) },
    categories: { query: LoadCategories, args: ({ model }) => ({ refresh: model.refresh }) },
    budgets: { query: LoadBudgets, args: ({ model }) => ({ month: currentMonth(), refresh: model.refresh }) },
    recurring: { query: LoadRecurring, args: ({ model }) => ({ refresh: model.refresh }) },
    loans: { query: LoadLoans, args: ({ model }) => ({ refresh: model.refresh }) },
    rules: { query: LoadRules, args: ({ model }) => ({ refresh: model.refresh }) }
  }
}).make({
  init: () => ({
    refresh: 0,
    notice: null,
    categoryName: "",
    categoryKind: "Expense",
    budgetCategoryId: "",
    budgetAmount: "",
    rulePattern: "",
    ruleCategoryId: "",
    recurringDescription: "",
    recurringDirection: "out",
    recurringAmount: "",
    recurringAccountId: "",
    recurringCategoryId: "",
    recurringDay: "",
    loanName: "",
    loanPrincipal: "",
    loanRate: "",
    loanMonths: "",
    loanAccountId: ""
  }),
  update: {
    EditedField: ($, { field, value }) => $.evolve({ [field]: value }),
    SubmittedCategory: ($) =>
      $.run(DoCreateCategory.make({
        name: $.model.categoryName.trim(),
        accountType: $.model.categoryKind === "Income" ? "Income" : "Expense"
      })),
    SubmittedBudget: ($) => {
      const amount = normalizeAmount($.model.budgetAmount)
      if (amount === undefined) return $.evolve({ notice: "Error: enter a positive monthly amount, e.g. 300." })
      return $.run(DoSetBudget.make({ categoryId: $.model.budgetCategoryId, amount }))
    },
    RemovedBudget: ($, { budgetId }) => $.run(DoRemoveBudget.make({ budgetId })),
    SubmittedRule: ($) => $.run(DoSetRule.make({ pattern: $.model.rulePattern.trim(), categoryId: $.model.ruleCategoryId })),
    RemovedRule: ($, { ruleId }) => $.run(DoRemoveRule.make({ ruleId })),
    SubmittedRecurring: ($) => {
      const m = $.model
      const amount = normalizeAmount(m.recurringAmount)
      if (amount === undefined) return $.evolve({ notice: "Error: enter a positive amount, e.g. 39.99." })
      const dayOfMonth = parseDayOfMonth(m.recurringDay)
      if (dayOfMonth === undefined) return $.evolve({ notice: "Error: the day of the month goes from 1 to 31." })
      return $.run(DoAddRecurring.make({
        description: m.recurringDescription.trim(),
        amount: m.recurringDirection === "in" ? amount : `-${amount}`,
        accountId: m.recurringAccountId,
        categoryId: m.recurringCategoryId,
        dayOfMonth
      }))
    },
    StoppedRecurring: ($, { recurringId }) => $.run(DoStopRecurring.make({ recurringId })),
    SubmittedLoan: ($) => {
      const m = $.model
      const principal = normalizeAmount(m.loanPrincipal)
      if (principal === undefined) return $.evolve({ notice: "Error: enter the amount borrowed, e.g. 15000." })
      const annualRate = percentToRate(m.loanRate)
      if (annualRate === undefined) {
        return $.evolve({ notice: "Error: enter the yearly rate in percent, e.g. 3.875 (at most 4 decimals)." })
      }
      const months = parseLoanMonths(m.loanMonths)
      if (months === undefined) return $.evolve({ notice: "Error: the duration is a number of months, from 1 to 1200." })
      return $.run(DoCreateLoan.make({ name: m.loanName.trim(), principal, annualRate, months, accountId: m.loanAccountId }))
    },
    SucceededAction: ($, { notice }) =>
      $.evolve({
        notice,
        refresh: $.model.refresh + 1,
        categoryName: "",
        budgetAmount: "",
        rulePattern: "",
        recurringDescription: "",
        recurringAmount: "",
        recurringDay: "",
        loanName: "",
        loanPrincipal: "",
        loanRate: "",
        loanMonths: ""
      }),
    FailedAction: ($, { reason }) => $.evolve({ notice: `Error: ${reason}` })
  },
  view: (h, model) => {
    const accounts: ReadonlyArray<Account> = AsyncResult.isSuccess(h.queries.overview) ? h.queries.overview.value.accounts : []
    const categories = AsyncResult.isSuccess(h.queries.categories) ? h.queries.categories.value : []
    const accountById = new Map(accounts.map((a) => [a.id, a]))
    const categoryName = new Map(categories.map((c) => [c.id, c.name]))
    const kindOf = (accountId: string) => accountById.get(accountId)?.type
    const expenseCategories = categories.filter((c) => kindOf(c.accountId) === "Expense")
    const incomeCategories = categories.filter((c) => kindOf(c.accountId) === "Income")
    const moneyAccounts = accounts.filter((a) => a.type === "Asset" || a.type === "Liability")
    const bankAccounts = accounts.filter((a) => a.type === "Asset")
    // Lists name accounts and sort categories by kind: they wait for both.
    const namesLoaded = AsyncResult.isSuccess(h.queries.overview) && AsyncResult.isSuccess(h.queries.categories)

    const edit = (field: Field) => ({ value }: { readonly value: string }) => PlanningMessage.EditedField({ field, value })
    const money = (amount: Amount) => h.span.class("tabular-nums whitespace-nowrap").children(`${formatMoney(amount)} €`)

    const field = (label: string, control: View.Input<PlanningMessage, never>, wide = false) =>
      h.label.class(ui.label, wide && "sm:col-span-2").children(label, control)
    const text = (name: Field, value: string, placeholder: string, extra?: { readonly inputmode?: string }) =>
      h.input
        .class(ui.field)
        .attr("required", "true")
        .attr("placeholder", placeholder)
        .attr("inputmode", extra?.inputmode)
        .value(value)
        .on("input", edit(name))
    const choice = (
      name: Field,
      value: string,
      prompt: string | undefined,
      options: ReadonlyArray<{ readonly value: string; readonly label: string }>
    ) =>
      h.select.class(ui.field).attr("required", "true").value(value).on("change", edit(name)).children(
        prompt !== undefined && h.option.attr("value", "").attr("disabled", "true").children(prompt),
        ...options.map((o) => h.option.attr("value", o.value).children(o.label))
      )
    const asOptions = (items: ReadonlyArray<{ readonly id: string; readonly name: string }>) =>
      items.map((i) => ({ value: i.id, label: i.name }))

    const formBlock = (
      title: string,
      onSubmit: PlanningMessage,
      running: boolean,
      submitLabel: string,
      ...fields: ReadonlyArray<View.Input<PlanningMessage, never>>
    ) =>
      h.form.class("flex flex-col gap-4 border-t border-line pt-4").on("submit", onSubmit).children(
        h.h3.class("text-xs font-medium text-subtle").children(title),
        h.div.class("grid grid-cols-1 gap-4 sm:grid-cols-2").children(...fields),
        h.div.children(h.button.class(ui.primaryButton).disabled(running).children(submitLabel))
      )

    const panel = (title: string, note: string, wide: boolean, ...body: ReadonlyArray<View.Input<PlanningMessage, never>>) =>
      h.section.class(ui.panel, wide && "lg:col-span-2").children(
        h.header.class("flex flex-col gap-0.5").children(
          h.h2.class(ui.panelTitle).children(title),
          h.p.class(ui.panelNote).children(note)
        ),
        ...body
      )

    const loadingText = () => h.p.class(ui.empty).children("Loading…")
    const loadFailed = (what: string) =>
      h.p.class(ui.errorNotice).attr("role", "alert").children(`${what} could not be loaded. Reload the page to try again.`)
    const tableHead = (...labels: ReadonlyArray<{ readonly label: string; readonly numeric?: boolean }>) =>
      h.thead(h.tr(
        ...labels.map((l, i) =>
          h.th
            .class(l.numeric === true ? ui.headNum : ui.headCell, i === 0 && "pl-5", i === labels.length - 1 && "pr-5")
            .attr("scope", "col")
            .children(l.label)
        )
      ))
    const removeButton = (label: string, running: boolean, message: PlanningMessage) =>
      h.button.class(ui.linkButton).attr("type", "button").disabled(running).on("click", message).children(label)

    // ---- Categories -------------------------------------------------------
    const categoryList = (title: string, items: ReadonlyArray<{ readonly id: string; readonly name: string }>) =>
      h.div.class("flex flex-col gap-2").children(
        h.h3.class("text-xs font-medium text-subtle").children(title),
        items.length === 0
          ? h.p.class(ui.empty).children("None yet.")
          : h.ul.class("flex flex-wrap gap-2").children(
            items.map((c) =>
              h.li.key(c.id).class("rounded-full border border-line bg-sunken px-3 py-1 text-sm text-ink").children(c.name)
            )
          )
      )

    const categoriesPanel = panel(
      "Categories",
      "What you spend on and where your money comes from.",
      false,
      AsyncResult.match(h.queries.categories, {
        onInitial: loadingText,
        onFailure: () => loadFailed("Categories"),
        onSuccess: () =>
          !namesLoaded ? loadingText() : h.div.class("flex flex-col gap-4").children(
            categoryList("Spending", expenseCategories),
            categoryList("Income", incomeCategories)
          )
      }),
      formBlock(
        "New category",
        PlanningMessage.SubmittedCategory(),
        h.isRunning(DoCreateCategory),
        "Create category",
        field("Name", text("categoryName", model.categoryName, "Groceries")),
        field(
          "Kind",
          choice("categoryKind", model.categoryKind, undefined, [
            { value: "Expense", label: "Spending" },
            { value: "Income", label: "Income" }
          ])
        )
      )
    )

    // ---- Budgets ----------------------------------------------------------
    const budgetsPanel = panel(
      "Monthly budgets",
      "A spending limit per category, renewed every month.",
      false,
      AsyncResult.match(h.queries.budgets, {
        onInitial: loadingText,
        onFailure: () => loadFailed("Budgets"),
        onSuccess: ({ value }) =>
          value.length === 0
            ? h.p.class(ui.empty).children("No budgets yet. Set one below to follow a category on the overview.")
            : h.div.class("-mx-5 overflow-x-auto").children(
              h.table.class(ui.table).children(
                tableHead({ label: "Category" }, { label: "Budget", numeric: true }, { label: "Spent this month", numeric: true }, { label: "" }),
                h.tbody(value.map((b) =>
                  h.tr.key(b.budgetId).children(
                    h.th.class(ui.cell, "pl-5 text-left font-medium").attr("scope", "row").children(b.name),
                    h.td.class(ui.numCell).children(money(b.amount)),
                    h.td.class(ui.numCell, isNegative(b.remaining) ? "text-loss" : "text-ink").children(money(b.spent)),
                    h.td.class(ui.cell, "pr-5 text-right").children(
                      removeButton("Remove", h.isRunning(DoRemoveBudget), PlanningMessage.RemovedBudget({ budgetId: b.budgetId }))
                    )
                  )
                ))
              )
            )
      }),
      formBlock(
        "Set a budget",
        PlanningMessage.SubmittedBudget(),
        h.isRunning(DoSetBudget),
        "Save budget",
        field("Category", choice("budgetCategoryId", model.budgetCategoryId, "Choose a category", asOptions(expenseCategories))),
        field("Per month (€)", text("budgetAmount", model.budgetAmount, "300", { inputmode: "decimal" }))
      )
    )

    // ---- Categorization rules ---------------------------------------------
    const rulesPanel = panel(
      "Categorization rules",
      "Imported transactions whose description contains the text go to the category, and the transaction form suggests it. Case and accents do not matter; the longest matching text wins.",
      true,
      AsyncResult.match(h.queries.rules, {
        onInitial: loadingText,
        onFailure: () => loadFailed("Rules"),
        onSuccess: ({ value }) =>
          !namesLoaded ? loadingText() : value.length === 0
            ? h.p.class(ui.empty).children("No rules yet. Add one below, for instance \"carrefour\" for Groceries.")
            : h.div.class("-mx-5 overflow-x-auto").children(
              h.table.class(ui.table).children(
                tableHead({ label: "Description contains" }, { label: "Category" }, { label: "" }),
                h.tbody(value.map((r) =>
                  h.tr.key(r.id).children(
                    h.th.class(ui.cell, "pl-5 text-left font-medium").attr("scope", "row").children(r.pattern),
                    h.td.class(ui.cell, "text-muted").children(categoryName.get(r.categoryId) ?? "Unknown category"),
                    h.td.class(ui.cell, "pr-5 text-right").children(
                      removeButton("Remove", h.isRunning(DoRemoveRule), PlanningMessage.RemovedRule({ ruleId: r.id }))
                    )
                  )
                ))
              )
            )
      }),
      formBlock(
        "Add a rule",
        PlanningMessage.SubmittedRule(),
        h.isRunning(DoSetRule),
        "Save rule",
        field("Description contains", text("rulePattern", model.rulePattern, "carrefour")),
        field(
          "Category",
          h.select.class(ui.field).attr("required", "true").value(model.ruleCategoryId).on("change", edit("ruleCategoryId")).children(
            h.option.attr("value", "").attr("disabled", "true").children("Choose a category"),
            h.optgroup.attr("label", "Spending").children(...expenseCategories.map((c) => h.option.attr("value", c.id).children(c.name))),
            h.optgroup.attr("label", "Income").children(...incomeCategories.map((c) => h.option.attr("value", c.id).children(c.name)))
          )
        )
      )
    )

    // ---- Recurring payments -----------------------------------------------
    const recurringCategories = model.recurringDirection === "in" ? incomeCategories : expenseCategories
    const recurringPanel = panel(
      "Recurring payments",
      "Rent, salary, subscriptions: recorded automatically on their day each month.",
      true,
      AsyncResult.match(h.queries.recurring, {
        onInitial: loadingText,
        onFailure: () => loadFailed("Recurring payments"),
        onSuccess: ({ value }) =>
          !namesLoaded
            ? loadingText()
            : value.length === 0
            ? h.p.class(ui.empty).children("No recurring payments yet.")
            : h.div.class("-mx-5 overflow-x-auto").children(
              h.table.class(ui.table).children(
                tableHead(
                  { label: "Description" },
                  { label: "Account" },
                  { label: "Category" },
                  { label: "Day" },
                  { label: "Next" },
                  { label: "Amount", numeric: true },
                  { label: "" }
                ),
                h.tbody(value.map((r) =>
                  h.tr.key(r.id).children(
                    h.th.class(ui.cell, "pl-5 text-left font-medium").attr("scope", "row").children(r.description),
                    h.td.class(ui.cell, "text-muted").children(accountById.get(r.accountId)?.name ?? "Unknown account"),
                    h.td.class(ui.cell, "text-muted").children(categoryName.get(r.categoryId) ?? "Unknown category"),
                    h.td.class(ui.cell, "text-muted tabular-nums").children(String(r.dayOfMonth)),
                    h.td.class(ui.cell, "whitespace-nowrap text-muted").children(dayName(r.nextDate)),
                    h.td.class(ui.numCell, isNegative(r.amount) ? "text-ink" : "text-gain").children(
                      isNegative(r.amount) ? money(r.amount) : h.span.children("+", money(r.amount))
                    ),
                    h.td.class(ui.cell, "pr-5 text-right").children(
                      removeButton("Stop", h.isRunning(DoStopRecurring), PlanningMessage.StoppedRecurring({ recurringId: r.id }))
                    )
                  )
                ))
              )
            )
      }),
      formBlock(
        "New recurring payment",
        PlanningMessage.SubmittedRecurring(),
        h.isRunning(DoAddRecurring),
        "Add recurring payment",
        field("Description", text("recurringDescription", model.recurringDescription, "Rent"), true),
        field(
          "Direction",
          choice("recurringDirection", model.recurringDirection, undefined, [
            { value: "out", label: "Money out (a bill)" },
            { value: "in", label: "Money in (a salary)" }
          ])
        ),
        field("Amount (€)", text("recurringAmount", model.recurringAmount, "800", { inputmode: "decimal" })),
        field(
          model.recurringDirection === "in" ? "Paid into" : "Paid from",
          choice("recurringAccountId", model.recurringAccountId, "Choose an account", asOptions(moneyAccounts))
        ),
        field(
          "Category",
          choice("recurringCategoryId", model.recurringCategoryId, "Choose a category", asOptions(recurringCategories))
        ),
        field("Day of the month", text("recurringDay", model.recurringDay, "5", { inputmode: "numeric" }))
      )
    )

    // ---- Loans --------------------------------------------------------------
    const loansPanel = panel(
      "Loans",
      "Repaid every month with constant payments; each payment splits into capital and interest.",
      true,
      AsyncResult.match(h.queries.loans, {
        onInitial: loadingText,
        onFailure: () => loadFailed("Loans"),
        onSuccess: ({ value }) =>
          value.length === 0
            ? h.p.class(ui.empty).children("No loans yet.")
            : h.div.class("-mx-5 overflow-x-auto").children(
              h.table.class(ui.table).children(
                tableHead(
                  { label: "Name" },
                  { label: "Borrowed", numeric: true },
                  { label: "Rate", numeric: true },
                  { label: "Payments", numeric: true },
                  { label: "Monthly", numeric: true },
                  { label: "Left to repay", numeric: true }
                ),
                h.tbody(value.map((loan) => {
                  const view = loanView(loan)
                  const monthly = loan.schedule[0]?.payment
                  return h.tr.key(loan.id).children(
                    h.th.class(ui.cell, "pl-5 text-left font-medium").attr("scope", "row").children(loan.name),
                    h.td.class(ui.numCell).children(money(loan.principal)),
                    h.td.class(ui.numCell).children(`${ratePercent(loan.annualRate)} %`),
                    h.td.class(ui.numCell, "text-muted").children(`${view.paidMonths} of ${view.months}`),
                    h.td.class(ui.numCell).children(monthly === undefined ? "" : money(monthly)),
                    h.td.class(ui.numCell, "pr-5 font-medium").children(money(view.remaining))
                  )
                }))
              )
            )
      }),
      formBlock(
        "New loan",
        PlanningMessage.SubmittedLoan(),
        h.isRunning(DoCreateLoan),
        "Add loan",
        field("Name", text("loanName", model.loanName, "Car")),
        field("Paid into", choice("loanAccountId", model.loanAccountId, "Choose a bank account", asOptions(bankAccounts))),
        field("Amount borrowed (€)", text("loanPrincipal", model.loanPrincipal, "15000", { inputmode: "decimal" })),
        field("Yearly rate (%)", text("loanRate", model.loanRate, "3.875", { inputmode: "decimal" })),
        field("Duration (months)", text("loanMonths", model.loanMonths, "48", { inputmode: "numeric" }))
      )
    )

    return h.div.class(ui.page).children(
      h.header.class("flex flex-col gap-1").children(
        h.h1.class(ui.pageTitle).children("Planning"),
        h.p.class(ui.pageLead).children("Categories, rules, budgets and everything that comes back every month.")
      ),
      model.notice !== null &&
        h.p
          .class(model.notice.startsWith("Error") ? ui.errorNotice : ui.notice)
          .attr("role", "status")
          .attr("aria-live", "polite")
          .children(model.notice),
      h.div.class("grid grid-cols-1 items-start gap-4 lg:grid-cols-2").children(
        categoriesPanel,
        budgetsPanel,
        recurringPanel,
        loansPanel,
        rulesPanel
      )
    )
  }
})

export const PlanningPage = Component.provide(PlanningDef, [
  LoadOverview.layer,
  LoadCategories.layer,
  LoadBudgets.layer,
  LoadRecurring.layer,
  LoadLoans.layer,
  LoadRules.layer,
  DoCreateCategory.layer,
  DoSetBudget.layer,
  DoRemoveBudget.layer,
  DoSetRule.layer,
  DoRemoveRule.layer,
  DoAddRecurring.layer,
  DoStopRecurring.layer,
  DoCreateLoan.layer
])
