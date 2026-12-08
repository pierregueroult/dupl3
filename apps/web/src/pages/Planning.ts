import { type Account, isNegative } from "@dupl3/ledger"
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
import { Feedback, answerIn, failure } from "../feedback.ts"
import { parseDayOfMonth, parseLoanMonths, percentToRate, ratePercent } from "../planningForm.ts"
import { LoadBudgets, LoadCategories, LoadLoans, LoadOverview, LoadRecurring, LoadRules, currentMonth } from "../queries.ts"
import { AppRoute } from "../routes.ts"
import { ui } from "../ui.ts"
import { asChoices, viewKit } from "../view.ts"

export const PlanningTab = Schema.Literals(["categories", "budgets", "recurring", "loans"])
export type PlanningTab = typeof PlanningTab.Type

const tabs: ReadonlyArray<{ readonly tab: PlanningTab; readonly label: string; readonly href: string }> = [
  { tab: "categories", label: "Categories and rules", href: AppRoute.Planning.href() },
  { tab: "budgets", label: "Budgets", href: AppRoute.PlanningBudgets.href() },
  { tab: "recurring", label: "Recurring payments", href: AppRoute.PlanningRecurring.href() },
  { tab: "loans", label: "Loans", href: AppRoute.PlanningLoans.href() }
]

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
  Answered: { feedback: Feedback }
})
type PlanningMessage = typeof PlanningMessage.Type

const PlanningModel = Schema.Struct({
  refresh: Schema.Number,
  feedback: Schema.NullOr(Feedback),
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

// Where each answer shows: beside the form that was sent, or above the
// table whose row was acted on.
const Area = {
  category: "category",
  rule: "rule",
  rules: "rules",
  budget: "budget",
  budgets: "budgets",
  recurring: "recurring",
  recurringList: "recurring-list",
  loan: "loan"
} as const

// The fields a successful form submission empties; choices stay.
const clearedOnSuccess: Partial<Record<string, Partial<Record<Field, string>>>> = {
  [Area.category]: { categoryName: "" },
  [Area.rule]: { rulePattern: "" },
  [Area.budget]: { budgetAmount: "" },
  [Area.recurring]: { recurringDescription: "", recurringAmount: "", recurringDay: "" },
  [Area.loan]: { loanName: "", loanPrincipal: "", loanRate: "", loanMonths: "" }
}

const dayName = (date: Date): string =>
  date.toLocaleString("en", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })

const PlanningDef = Html.component({
  name: "Planning",
  props: Schema.Struct({ tab: PlanningTab }),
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
    feedback: null,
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
      }).pipe(answerIn(Area.category))),
    SubmittedBudget: ($) => {
      const amount = normalizeAmount($.model.budgetAmount)
      if (amount === undefined) return $.evolve({ feedback: failure(Area.budget, "Enter a positive monthly amount, e.g. 300.") })
      return $.run(DoSetBudget.make({ categoryId: $.model.budgetCategoryId, amount }).pipe(answerIn(Area.budget)))
    },
    RemovedBudget: ($, { budgetId }) => $.run(DoRemoveBudget.make({ budgetId }).pipe(answerIn(Area.budgets))),
    SubmittedRule: ($) =>
      $.run(
        DoSetRule.make({ pattern: $.model.rulePattern.trim(), categoryId: $.model.ruleCategoryId }).pipe(answerIn(Area.rule))
      ),
    RemovedRule: ($, { ruleId }) => $.run(DoRemoveRule.make({ ruleId }).pipe(answerIn(Area.rules))),
    SubmittedRecurring: ($) => {
      const m = $.model
      const amount = normalizeAmount(m.recurringAmount)
      if (amount === undefined) return $.evolve({ feedback: failure(Area.recurring, "Enter a positive amount, e.g. 39.99.") })
      const dayOfMonth = parseDayOfMonth(m.recurringDay)
      if (dayOfMonth === undefined) {
        return $.evolve({ feedback: failure(Area.recurring, "The day of the month goes from 1 to 31.") })
      }
      return $.run(DoAddRecurring.make({
        description: m.recurringDescription.trim(),
        amount: m.recurringDirection === "in" ? amount : `-${amount}`,
        accountId: m.recurringAccountId,
        categoryId: m.recurringCategoryId,
        dayOfMonth
      }).pipe(answerIn(Area.recurring)))
    },
    StoppedRecurring: ($, { recurringId }) =>
      $.run(DoStopRecurring.make({ recurringId }).pipe(answerIn(Area.recurringList))),
    SubmittedLoan: ($) => {
      const m = $.model
      const principal = normalizeAmount(m.loanPrincipal)
      if (principal === undefined) return $.evolve({ feedback: failure(Area.loan, "Enter the amount borrowed, e.g. 15000.") })
      const annualRate = percentToRate(m.loanRate)
      if (annualRate === undefined) {
        return $.evolve({ feedback: failure(Area.loan, "Enter the yearly rate in percent, e.g. 3.875 (at most 4 decimals).") })
      }
      const months = parseLoanMonths(m.loanMonths)
      if (months === undefined) {
        return $.evolve({ feedback: failure(Area.loan, "The duration is a number of months, from 1 to 1200.") })
      }
      return $.run(
        DoCreateLoan.make({ name: m.loanName.trim(), principal, annualRate, months, accountId: m.loanAccountId }).pipe(
          answerIn(Area.loan)
        )
      )
    },
    Answered: ($, { feedback }) =>
      feedback.failed
        ? $.evolve({ feedback })
        : $.evolve({ feedback, refresh: $.model.refresh + 1, ...clearedOnSuccess[feedback.area] })
  },
  view: (h, model) => {
    const kit = viewKit(h)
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

    const edit = (field: Field) => (value: string) => PlanningMessage.EditedField({ field, value })
    const tab = h.props.tab
    type Child = View.Input<PlanningMessage, never>

    // A list (two thirds) and the form that adds to it (one third).
    const section = (list: Child, form: Child) =>
      h.div.class("grid grid-cols-1 items-start gap-4 lg:grid-cols-3").children(list, form)

    const form = (
      title: string,
      onSubmit: PlanningMessage,
      running: boolean,
      submitLabel: string,
      area: string,
      ...fields: ReadonlyArray<Child>
    ) =>
      kit.panel(
        title,
        undefined,
        false,
        h.form.class("flex flex-col gap-4").on("submit", onSubmit).children(
          ...fields,
          kit.submitRow(submitLabel, running, model.feedback, area)
        )
      )

    const listPanel = (title: string, note: string, area: string | undefined, body: Child) =>
      kit.panel(title, note, "lg:col-span-2", area !== undefined && kit.feedback(model.feedback, area), body)

    // ---- Categories and rules -------------------------------------------
    const categoryList = (title: string, items: ReadonlyArray<{ readonly id: string; readonly name: string }>) =>
      h.div.class("flex flex-col gap-2").children(
        h.h3.class("text-xs font-medium text-subtle").children(title),
        items.length === 0
          ? kit.empty("None yet.")
          : h.ul.class("flex flex-wrap gap-2").children(
            items.map((c) =>
              h.li.key(c.id).class("rounded-full border border-line bg-sunken px-3 py-1 text-sm text-ink").children(c.name)
            )
          )
      )

    const categoriesTab = (): ReadonlyArray<Child> => [
      section(
        listPanel(
          "Categories",
          "What you spend on and where your money comes from.",
          undefined,
          AsyncResult.match(h.queries.categories, {
            onInitial: kit.loading,
            onFailure: () => kit.loadFailed("Categories"),
            onSuccess: () =>
              !namesLoaded ? kit.loading() : h.div.class("flex flex-col gap-4").children(
                categoryList("Spending", expenseCategories),
                categoryList("Income", incomeCategories)
              )
          })
        ),
        form(
          "New category",
          PlanningMessage.SubmittedCategory(),
          h.isRunning(DoCreateCategory),
          "Create category",
          Area.category,
          kit.field("Name", kit.textInput(model.categoryName, edit("categoryName"), { placeholder: "Groceries" })),
          kit.field(
            "Kind",
            kit.select(model.categoryKind, edit("categoryKind"), [
              { value: "Expense", label: "Spending" },
              { value: "Income", label: "Income" }
            ])
          )
        )
      ),
      section(
        listPanel(
          "Categorization rules",
          "Imported transactions whose description contains the text go to the category, and the transaction form suggests it. Case and accents do not matter; the longest matching text wins.",
          Area.rules,
          AsyncResult.match(h.queries.rules, {
            onInitial: kit.loading,
            onFailure: () => kit.loadFailed("Rules"),
            onSuccess: ({ value }) =>
              !namesLoaded ? kit.loading() : value.length === 0
                ? kit.empty("No rules yet. Add one, for instance \"carrefour\" for Groceries.")
                : kit.table(
                  [{ label: "Description contains" }, { label: "Category" }, { label: "" }],
                  value.map((r) =>
                    h.tr.key(r.id).children(
                      h.th.class(ui.cell, "pl-5 text-left font-medium").attr("scope", "row").children(r.pattern),
                      h.td.class(ui.cell, "text-muted").children(categoryName.get(r.categoryId) ?? "Unknown category"),
                      h.td.class(ui.cell, "pr-5 text-right").children(
                        kit.linkButton("Remove", h.isRunning(DoRemoveRule), PlanningMessage.RemovedRule({ ruleId: r.id }))
                      )
                    )
                  )
                )
          })
        ),
        form(
          "Add a rule",
          PlanningMessage.SubmittedRule(),
          h.isRunning(DoSetRule),
          "Save rule",
          Area.rule,
          kit.field("Description contains", kit.textInput(model.rulePattern, edit("rulePattern"), { placeholder: "carrefour" })),
          kit.field(
            "Category",
            kit.groupedSelect(model.ruleCategoryId, edit("ruleCategoryId"), [
              { label: "Spending", choices: asChoices(expenseCategories) },
              { label: "Income", choices: asChoices(incomeCategories) }
            ], "Choose a category")
          )
        )
      )
    ]

    // ---- Budgets ------------------------------------------------------------
    const budgetsTab = (): ReadonlyArray<Child> => [
      section(
        listPanel(
          "Monthly budgets",
          "A spending limit per category, renewed every month.",
          Area.budgets,
          AsyncResult.match(h.queries.budgets, {
            onInitial: kit.loading,
            onFailure: () => kit.loadFailed("Budgets"),
            onSuccess: ({ value }) =>
              value.length === 0
                ? kit.empty("No budgets yet. Set one to follow a category on the overview.")
                : kit.table(
                  [{ label: "Category" }, { label: "Budget", numeric: true }, { label: "Spent this month", numeric: true }, { label: "" }],
                  value.map((b) =>
                    h.tr.key(b.budgetId).children(
                      h.th.class(ui.cell, "pl-5 text-left font-medium").attr("scope", "row").children(b.name),
                      h.td.class(ui.numCell).children(kit.money(b.amount)),
                      h.td.class(ui.numCell, isNegative(b.remaining) ? "text-loss" : "text-ink").children(kit.money(b.spent)),
                      h.td.class(ui.cell, "pr-5 text-right").children(
                        kit.linkButton("Remove", h.isRunning(DoRemoveBudget), PlanningMessage.RemovedBudget({ budgetId: b.budgetId }))
                      )
                    )
                  )
                )
          })
        ),
        form(
          "Set a budget",
          PlanningMessage.SubmittedBudget(),
          h.isRunning(DoSetBudget),
          "Save budget",
          Area.budget,
          kit.field(
            "Category",
            kit.select(model.budgetCategoryId, edit("budgetCategoryId"), asChoices(expenseCategories), "Choose a category")
          ),
          kit.field(
            "Per month (€)",
            kit.textInput(model.budgetAmount, edit("budgetAmount"), { placeholder: "300", inputmode: "decimal" })
          )
        )
      )
    ]

    // ---- Recurring payments -------------------------------------------------
    const recurringCategories = model.recurringDirection === "in" ? incomeCategories : expenseCategories
    const recurringTab = (): ReadonlyArray<Child> => [
      section(
        listPanel(
          "Recurring payments",
          "Rent, salary, subscriptions: recorded automatically on their day each month.",
          Area.recurringList,
          AsyncResult.match(h.queries.recurring, {
            onInitial: kit.loading,
            onFailure: () => kit.loadFailed("Recurring payments"),
            onSuccess: ({ value }) =>
              !namesLoaded
                ? kit.loading()
                : value.length === 0
                ? kit.empty("No recurring payments yet.")
                : kit.table(
                  [
                    { label: "Description" },
                    { label: "Account" },
                    { label: "Category" },
                    { label: "Next" },
                    { label: "Amount", numeric: true },
                    { label: "" }
                  ],
                  value.map((r) =>
                    h.tr.key(r.id).children(
                      h.th.class(ui.cell, "pl-5 text-left font-medium").attr("scope", "row").children(r.description),
                      h.td.class(ui.cell, "text-muted").children(accountById.get(r.accountId)?.name ?? "Unknown account"),
                      h.td.class(ui.cell, "text-muted").children(categoryName.get(r.categoryId) ?? "Unknown category"),
                      h.td.class(ui.cell, "whitespace-nowrap text-muted").attr("title", `Every month on day ${r.dayOfMonth}`).children(
                        dayName(r.nextDate)
                      ),
                      h.td.class(ui.numCell, isNegative(r.amount) ? "text-ink" : "text-gain").children(
                        isNegative(r.amount) ? kit.money(r.amount) : h.span.children("+", kit.money(r.amount))
                      ),
                      h.td.class(ui.cell, "pr-5 text-right").children(
                        kit.linkButton("Stop", h.isRunning(DoStopRecurring), PlanningMessage.StoppedRecurring({ recurringId: r.id }))
                      )
                    )
                  )
                )
          })
        ),
        form(
          "New recurring payment",
          PlanningMessage.SubmittedRecurring(),
          h.isRunning(DoAddRecurring),
          "Add recurring payment",
          Area.recurring,
          kit.field("Description", kit.textInput(model.recurringDescription, edit("recurringDescription"), { placeholder: "Rent" })),
          kit.field(
            "Direction",
            kit.select(model.recurringDirection, edit("recurringDirection"), [
              { value: "out", label: "Money out (a bill)" },
              { value: "in", label: "Money in (a salary)" }
            ])
          ),
          h.div.class("grid grid-cols-2 gap-4").children(
            kit.field(
              "Amount (€)",
              kit.textInput(model.recurringAmount, edit("recurringAmount"), { placeholder: "800", inputmode: "decimal" })
            ),
            kit.field(
              "Day of the month",
              kit.textInput(model.recurringDay, edit("recurringDay"), { placeholder: "5", inputmode: "numeric" })
            )
          ),
          kit.field(
            model.recurringDirection === "in" ? "Paid into" : "Paid from",
            kit.select(model.recurringAccountId, edit("recurringAccountId"), asChoices(moneyAccounts), "Choose an account")
          ),
          kit.field(
            "Category",
            kit.select(model.recurringCategoryId, edit("recurringCategoryId"), asChoices(recurringCategories), "Choose a category")
          )
        )
      )
    ]

    // ---- Loans --------------------------------------------------------------
    const loansTab = (): ReadonlyArray<Child> => [
      section(
        listPanel(
          "Loans",
          "Repaid every month with constant payments; each payment splits into capital and interest.",
          undefined,
          AsyncResult.match(h.queries.loans, {
            onInitial: kit.loading,
            onFailure: () => kit.loadFailed("Loans"),
            onSuccess: ({ value }) =>
              value.length === 0
                ? kit.empty("No loans yet.")
                : kit.table(
                  [
                    { label: "Name" },
                    { label: "Borrowed", numeric: true },
                    { label: "Rate", numeric: true },
                    { label: "Payments", numeric: true },
                    { label: "Monthly", numeric: true },
                    { label: "Left to repay", numeric: true }
                  ],
                  value.map((loan) => {
                    const view = loanView(loan)
                    const monthly = loan.schedule[0]?.payment
                    return h.tr.key(loan.id).children(
                      h.th.class(ui.cell, "pl-5 text-left font-medium").attr("scope", "row").children(loan.name),
                      h.td.class(ui.numCell).children(kit.money(loan.principal)),
                      h.td.class(ui.numCell).children(`${ratePercent(loan.annualRate)} %`),
                      h.td.class(ui.numCell, "text-muted").children(`${view.paidMonths} of ${view.months}`),
                      h.td.class(ui.numCell).children(monthly === undefined ? "" : kit.money(monthly)),
                      h.td.class(ui.numCell, "pr-5 font-medium").children(kit.money(view.remaining))
                    )
                  })
                )
          })
        ),
        form(
          "New loan",
          PlanningMessage.SubmittedLoan(),
          h.isRunning(DoCreateLoan),
          "Add loan",
          Area.loan,
          kit.field("Name", kit.textInput(model.loanName, edit("loanName"), { placeholder: "Car" })),
          kit.field(
            "Paid into",
            kit.select(model.loanAccountId, edit("loanAccountId"), asChoices(bankAccounts), "Choose a bank account")
          ),
          kit.field(
            "Amount borrowed (€)",
            kit.textInput(model.loanPrincipal, edit("loanPrincipal"), { placeholder: "15000", inputmode: "decimal" })
          ),
          h.div.class("grid grid-cols-2 gap-4").children(
            kit.field("Yearly rate (%)", kit.textInput(model.loanRate, edit("loanRate"), { placeholder: "3.875", inputmode: "decimal" })),
            kit.field("Months", kit.textInput(model.loanMonths, edit("loanMonths"), { placeholder: "48", inputmode: "numeric" }))
          )
        )
      )
    ]

    const content = tab === "budgets"
      ? budgetsTab()
      : tab === "recurring"
      ? recurringTab()
      : tab === "loans"
      ? loansTab()
      : categoriesTab()

    return h.div.class(ui.page).children(
      kit.pageHeader("Planning", "Categories, rules, budgets and everything that comes back every month."),
      h.nav.class("flex gap-1 overflow-x-auto border-b border-line").attr("aria-label", "Planning sections").children(
        tabs.map((t) =>
          h.a
            .key(t.tab)
            .class(
              "shrink-0 border-b-2 border-transparent px-3 py-2 text-sm font-medium text-muted hover:text-ink",
              "aria-[current=page]:border-accent aria-[current=page]:text-accent"
            )
            .attr("href", t.href)
            .attr("aria-current", t.tab === tab ? "page" : undefined)
            .children(t.label)
        )
      ),
      ...content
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
