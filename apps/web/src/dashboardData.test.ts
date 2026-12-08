import { type Account, type AccountForecast, format, fromString } from "@dupl3/ledger"
import { expect, test } from "bun:test"
import { accountGroups, cashAhead, spendingRows } from "./dashboardData.ts"

const account = (id: string, type: Account["type"]): Account => ({ id, name: id, type, currency: "EUR" })

test("debts are shown as what is still owed", () => {
  const groups = accountGroups(
    [account("checking", "Asset"), account("card", "Liability"), account("food", "Expense")],
    [{ accountId: "checking", balance: fromString("1000") }, { accountId: "card", balance: fromString("-300") }]
  )
  expect(groups.held.map((l) => [l.id, format(l.amount)])).toEqual([["checking", "1000"]])
  expect(groups.owed.map((l) => [l.id, format(l.amount)])).toEqual([["card", "300"]])
})

test("cash ahead only counts asset accounts and carries balances across months", () => {
  const accounts = [account("checking", "Asset"), account("savings", "Asset"), account("food", "Expense")]
  const balances = [
    { accountId: "checking", balance: fromString("1000") },
    { accountId: "savings", balance: fromString("500") },
    { accountId: "food", balance: fromString("200") }
  ]
  const forecast: ReadonlyArray<AccountForecast> = [
    { accountId: "checking", name: "checking", currentBalance: fromString("1000"), projections: [
      { month: "2027-01", delta: fromString("-800"), balance: fromString("200") },
      { month: "2027-03", delta: fromString("2500"), balance: fromString("2700") }
    ] },
    { accountId: "savings", name: "savings", currentBalance: fromString("500"), projections: [
      { month: "2027-02", delta: fromString("100"), balance: fromString("600") }
    ] },
    { accountId: "food", name: "food", currentBalance: fromString("200"), projections: [
      { month: "2027-01", delta: fromString("800"), balance: fromString("1000") }
    ] }
  ]
  expect(cashAhead(accounts, balances, forecast).map((p) => [p.month, format(p.cash)])).toEqual([
    [undefined, "1500"],
    ["2027-01", "700"],
    ["2027-02", "800"],
    ["2027-03", "3300"]
  ])
})

test("spending rows keep expenses, largest first, with budgets even when nothing is spent", () => {
  const rows = spendingRows(
    [
      { categoryId: "food", name: "Food", total: fromString("120") },
      { categoryId: "rent", name: "Rent", total: fromString("800") },
      { categoryId: "salary", name: "Salary", total: fromString("-2500") }
    ],
    [
      { budgetId: "b1", categoryId: "food", name: "Food", amount: fromString("100"), spent: fromString("120"), remaining: fromString("-20") },
      { budgetId: "b2", categoryId: "fun", name: "Fun", amount: fromString("50"), spent: fromString("0"), remaining: fromString("50") }
    ]
  )
  expect(rows.map((r) => [r.name, format(r.spent), r.budget === undefined ? null : format(r.budget)])).toEqual([
    ["Rent", "800", null],
    ["Food", "120", "100"],
    ["Fun", "0", "50"]
  ])
})
