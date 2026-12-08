import { expect, test } from "bun:test"
import { BunServices } from "@effect/platform-bun"
import { Effect } from "effect"
import * as Amount from "./Amount.ts"
import { Ledger } from "./Ledger.ts"
import { Cobol } from "./Cobol.ts"
import { advanceMonth } from "./Recurring.ts"
import { installmentDueDate } from "./Loan.ts"

const withLedger = <A, E>(effect: Effect.Effect<A, E, Ledger | Cobol>) =>
  Effect.runPromise(
    effect.pipe(
      Effect.provide(Ledger.layerMemory),
      Effect.provide(Cobol.layer),
      Effect.provide(BunServices.layer)
    )
  )

const setup = Effect.gen(function*() {
  const ledger = yield* Ledger
  const checking = yield* ledger.createAccount({ name: "Checking", type: "Asset", currency: "EUR" })
  const savings = yield* ledger.createAccount({ name: "Savings", type: "Asset", currency: "EUR" })
  const expense = yield* ledger.createAccount({ name: "Food", type: "Expense", currency: "EUR" })
  const income = yield* ledger.createAccount({ name: "Salary", type: "Income", currency: "EUR" })
  return { ledger, checking, savings, expense, income }
})

test("amounts are exact decimals, never floats", () => {
  const sum = Amount.sumAll([Amount.fromString("0.1"), Amount.fromString("0.2")])
  expect(Amount.format(sum)).toBe("0.3")
  expect(Amount.isZero(Amount.sumAll([Amount.fromString("0.1"), Amount.fromString("0.2"), Amount.fromString("-0.3")]))).toBe(true)
})

test("posting a balanced expense updates balances (computed by COBOL)", async () => {
  await withLedger(Effect.gen(function*() {
    const { ledger, checking, expense } = yield* setup
    yield* ledger.post({
      date: new Date("2026-12-06"),
      description: "Groceries",
      postings: [
        { accountId: expense.id, amount: Amount.fromString("42.10") },
        { accountId: checking.id, amount: Amount.fromString("-42.10") }
      ]
    })
    const balances = yield* ledger.balances
    const byId = new Map(balances.map((b) => [b.accountId, b.balance]))
    expect(Amount.format(byId.get(checking.id)!)).toBe("-42.1")
    expect(Amount.format(byId.get(expense.id)!)).toBe("42.1")
  }))
})

test("an unbalanced entry is rejected with its difference", async () => {
  await withLedger(Effect.gen(function*() {
    const { ledger, checking, expense } = yield* setup
    const error = yield* Effect.flip(ledger.post({
      date: new Date("2026-12-06"),
      description: "Broken",
      postings: [
        { accountId: expense.id, amount: Amount.fromString("10") },
        { accountId: checking.id, amount: Amount.fromString("-9") }
      ]
    }))
    expect(error._tag).toBe("UnbalancedEntry")
    if (error._tag === "UnbalancedEntry") {
      expect(error.difference).toBe("1.0000")
    }
    expect((yield* ledger.listEntries)).toEqual([])
  }))
})

test("an entry with a single posting is invalid", async () => {
  await withLedger(Effect.gen(function*() {
    const { ledger, checking } = yield* setup
    const error = yield* Effect.flip(ledger.post({
      date: new Date("2026-12-06"),
      description: "Lonely",
      postings: [{ accountId: checking.id, amount: Amount.fromString("5") }]
    }))
    expect(error._tag).toBe("InvalidEntry")
  }))
})

test("posting to an unknown account is rejected", async () => {
  await withLedger(Effect.gen(function*() {
    const { ledger, checking } = yield* setup
    const error = yield* Effect.flip(ledger.post({
      date: new Date("2026-12-06"),
      description: "Ghost",
      postings: [
        { accountId: "nope", amount: Amount.fromString("5") },
        { accountId: checking.id, amount: Amount.fromString("-5") }
      ]
    }))
    expect(error._tag).toBe("UnknownAccount")
  }))
})

test("a transfer between two asset accounts is not income or expense", async () => {
  await withLedger(Effect.gen(function*() {
    const { ledger, checking, savings } = yield* setup
    yield* ledger.post({
      date: new Date("2026-12-06"),
      description: "Move to savings",
      postings: [
        { accountId: savings.id, amount: Amount.fromString("200") },
        { accountId: checking.id, amount: Amount.fromString("-200") }
      ]
    })
    const balances = yield* ledger.balances
    const byId = new Map(balances.map((b) => [b.accountId, Amount.format(b.balance)]))
    expect(byId.get(checking.id)).toBe("-200")
    expect(byId.get(savings.id)).toBe("200")
    expect(byId.has([...byId.keys()].find((k) => k.includes("Income")) ?? "")).toBe(false)
  }))
})

test("posted entries are immutable", async () => {
  await withLedger(Effect.gen(function*() {
    const { ledger, checking, income } = yield* setup
    const first = yield* ledger.post({
      date: new Date("2026-12-06"),
      description: "Salary",
      postings: [
        { accountId: checking.id, amount: Amount.fromString("1000") },
        { accountId: income.id, amount: Amount.fromString("-1000") }
      ]
    })
    yield* ledger.post({
      date: new Date("2026-12-07"),
      description: "Second",
      postings: [
        { accountId: checking.id, amount: Amount.fromString("1") },
        { accountId: income.id, amount: Amount.fromString("-1") }
      ]
    })
    const entries = yield* ledger.listEntries
    expect(entries.length).toBe(2)
    expect(entries[0]).toEqual({ ...first, reconciled: false })
  }))
})

test("categories: create, list, duplicate rejected", async () => {
  await withLedger(Effect.gen(function*() {
    const { ledger } = yield* setup
    const food = yield* ledger.createCategory({ name: "Food", accountType: "Expense", currency: "EUR" })
    expect(food.accountId).not.toBe("")
    const dup = yield* Effect.flip(ledger.createCategory({ name: "food", accountType: "Expense", currency: "EUR" }))
    expect(dup._tag).toBe("DuplicateCategory")
    expect((yield* ledger.listCategories).map((c) => c.name)).toEqual(["Food"])
  }))
})

test("posting an entry with an unknown category is rejected", async () => {
  await withLedger(Effect.gen(function*() {
    const { ledger, checking, savings } = yield* setup
    const error = yield* Effect.flip(ledger.post({
      date: new Date("2026-12-06"),
      description: "x",
      categoryId: "nope",
      postings: [
        { accountId: checking.id, amount: Amount.fromString("1") },
        { accountId: savings.id, amount: Amount.fromString("-1") }
      ]
    }))
    expect(error._tag).toBe("UnknownCategory")
  }))
})

test("an account may appear only once per entry", async () => {
  await withLedger(Effect.gen(function*() {
    const { ledger, checking, expense } = yield* setup
    const error = yield* Effect.flip(ledger.post({
      date: new Date("2026-12-06"),
      description: "x",
      postings: [
        { accountId: checking.id, amount: Amount.fromString("1") },
        { accountId: checking.id, amount: Amount.fromString("1") },
        { accountId: expense.id, amount: Amount.fromString("-2") }
      ]
    }))
    expect(error._tag).toBe("InvalidEntry")
  }))
})

test("importCsv turns statement rows into balanced categorized entries", async () => {
  await withLedger(Effect.gen(function*() {
    const { ledger, checking } = yield* setup
    const csv = [
      "date,description,amount,category",
      "2026-12-01,Salary,2500,Salary",
      "2026-12-02,\"Grocery store, corner\",-42.10,Food",
      "2026-12-03,Coffee,-3.50"
    ].join("\n")
    const result = yield* ledger.importCsv({ accountId: checking.id, csv })
    expect(result.count).toBe(3)
    const entries = yield* ledger.listEntries
    expect(entries.length).toBe(3)
    const grocery = entries[1]!
    expect(grocery.description).toBe("Grocery store, corner")
    const categories = yield* ledger.listCategories
    expect(categories.map((c) => c.name).sort()).toEqual(["Food", "Salary", "Uncategorized"])
    const balances = yield* ledger.balances
    const byId = new Map(balances.map((b) => [b.accountId, Amount.format(b.balance)]))
    expect(byId.get(checking.id)).toBe("2454.4")
    const foodCategory = categories.find((c) => c.name === "Food")!
    expect(byId.get(foodCategory.accountId)).toBe("42.1")
  }))
})

test("importCsv reports the line of a bad amount", async () => {
  await withLedger(Effect.gen(function*() {
    const { ledger, checking } = yield* setup
    const error = yield* Effect.flip(ledger.importCsv({
      accountId: checking.id,
      csv: "date,description,amount\n2026-12-01,ok,-10\n2026-12-02,bad,abc"
    }))
    expect(error._tag).toBe("CsvImportError")
    if (error._tag === "CsvImportError") {
      expect(error.line).toBe(3)
      expect(error.reason).toContain("abc")
    }
  }))
})

test("summary computes assets, income, expenses and net worth via COBOL", async () => {
  await withLedger(Effect.gen(function*() {
    const { ledger, checking } = yield* setup
    yield* ledger.importCsv({
      accountId: checking.id,
      csv: "date,description,amount,category\n2026-12-01,Salary,2500,Salary\n2026-12-02,Groceries,-42.10,Food"
    })
    const s = yield* ledger.summary
    expect(Amount.format(s.assets)).toBe("2457.9")
    expect(Amount.format(s.liabilities)).toBe("0")
    expect(Amount.format(s.income)).toBe("2500")
    expect(Amount.format(s.expenses)).toBe("42.1")
    expect(Amount.format(s.netWorth)).toBe("2457.9")
    const food = s.byCategory.find((c) => c.name === "Food")!
    expect(Amount.format(food.total)).toBe("42.1")
  }))
})

test("budgets: set, upsert, unknown category and non-positive rejected", async () => {
  await withLedger(Effect.gen(function*() {
    const { ledger } = yield* setup
    const food = yield* ledger.createCategory({ name: "Food", accountType: "Expense", currency: "EUR" })
    const b = yield* ledger.setBudget({ categoryId: food.id, amount: Amount.fromString("300") })
    expect(Amount.format(b.amount)).toBe("300")
    const b2 = yield* ledger.setBudget({ categoryId: food.id, amount: Amount.fromString("350") })
    expect(b2.id).toBe(b.id)
    expect((yield* ledger.listBudgets).length).toBe(1)
    expect(Amount.format((yield* ledger.listBudgets)[0]!.amount)).toBe("350")
    const err1 = yield* Effect.flip(ledger.setBudget({ categoryId: "nope", amount: Amount.fromString("10") }))
    expect(err1._tag).toBe("UnknownCategory")
    const err2 = yield* Effect.flip(ledger.setBudget({ categoryId: food.id, amount: Amount.fromString("-5") }))
    expect(err2._tag).toBe("InvalidBudget")
  }))
})

test("budgetStatus counts only the given month (COBOL), remaining = amount - spent", async () => {
  await withLedger(Effect.gen(function*() {
    const { ledger, checking } = yield* setup
    const food = yield* ledger.createCategory({ name: "Food", accountType: "Expense", currency: "EUR" })
    yield* ledger.setBudget({ categoryId: food.id, amount: Amount.fromString("100") })
    yield* ledger.importCsv({
      accountId: checking.id,
      csv: "date,description,amount,category\n2026-12-02,Groceries,-42.10,Food\n2026-12-15,More food,-10,Food\n2026-11-30,Last month,-99,Food"
    })
    const status = yield* ledger.budgetStatus("2026-12")
    expect(status.length).toBe(1)
    expect(status[0]!.name).toBe("Food")
    expect(Amount.format(status[0]!.spent)).toBe("52.1")
    expect(Amount.format(status[0]!.remaining)).toBe("47.9")
    const nov = yield* ledger.budgetStatus("2026-11")
    expect(Amount.format(nov[0]!.spent)).toBe("99")
  }))
})

test("reconcile marks entries; unknown entry rejected", async () => {
  await withLedger(Effect.gen(function*() {
    const { ledger, checking } = yield* setup
    const err = yield* Effect.flip(ledger.reconcile("nope"))
    expect(err._tag).toBe("UnknownEntry")
    const result = yield* ledger.importCsv({
      accountId: checking.id,
      csv: "date,description,amount\n2026-12-01,Salary,2500\n2026-12-02,Groceries,-42.10\n2026-12-03,Coffee,-3.50"
    })
    const first = result.entries[0]!
    yield* ledger.reconcile(first.id)
    const entries = yield* ledger.listEntries
    expect(entries.find((e) => e.id === first.id)!.reconciled).toBe(true)
    expect(entries.filter((e) => e.reconciled).length).toBe(1)
    yield* ledger.unreconcile(first.id)
    expect((yield* ledger.listEntries).find((e) => e.id === first.id)!.reconciled).toBe(false)
  }))
})

test("reconciliation splits balances into reconciled and pending (COBOL)", async () => {
  await withLedger(Effect.gen(function*() {
    const { ledger, checking } = yield* setup
    const result = yield* ledger.importCsv({
      accountId: checking.id,
      csv: "date,description,amount\n2026-12-01,Salary,2500\n2026-12-02,Groceries,-42.10\n2026-12-03,Coffee,-3.50"
    })
    yield* ledger.reconcile(result.entries[0]!.id)
    const status = yield* ledger.reconciliation(checking.id)
    expect(Amount.format(status.reconciledBalance)).toBe("2500")
    expect(Amount.format(status.pendingBalance)).toBe("-45.6")
    expect(status.pendingCount).toBe(2)
  }))
})

test("recurring: add validates account/category/amount, nextDate is the next occurrence", async () => {
  await withLedger(Effect.gen(function*() {
    const { ledger, checking } = yield* setup
    const food = yield* ledger.createCategory({ name: "Food", accountType: "Expense", currency: "EUR" })
    const err1 = yield* Effect.flip(ledger.addRecurring({ description: "x", amount: Amount.fromString("10"), accountId: "nope", categoryId: food.id, dayOfMonth: 15 }))
    expect(err1._tag).toBe("UnknownAccount")
    const err2 = yield* Effect.flip(ledger.addRecurring({ description: "x", amount: Amount.fromString("10"), accountId: checking.id, categoryId: "nope", dayOfMonth: 15 }))
    expect(err2._tag).toBe("UnknownCategory")
    const err3 = yield* Effect.flip(ledger.addRecurring({ description: "x", amount: Amount.fromString("0"), accountId: checking.id, categoryId: food.id, dayOfMonth: 15 }))
    expect(err3._tag).toBe("InvalidRecurring")
    const r = yield* ledger.addRecurring({ description: "Rent", amount: Amount.fromString("800"), accountId: checking.id, categoryId: food.id, dayOfMonth: 15 })
    expect(r.nextDate.getUTCDate()).toBe(15)
    expect(r.nextDate.getTime()).toBeGreaterThan(Date.now() - 24 * 3600 * 1000)
  }))
})

test("recurring: moves money on a bank account or a debt, never on its category's account", async () => {
  await withLedger(Effect.gen(function*() {
    const { ledger, checking } = yield* setup
    const food = yield* ledger.createCategory({ name: "Courses", accountType: "Expense", currency: "EUR" })
    const onCategory = yield* Effect.flip(ledger.addRecurring({ description: "x", amount: Amount.fromString("-10"), accountId: food.accountId, categoryId: food.id, dayOfMonth: 3 }))
    expect(onCategory._tag).toBe("InvalidRecurring")
    const other = yield* ledger.createCategory({ name: "Loisirs", accountType: "Expense", currency: "EUR" })
    const onExpense = yield* Effect.flip(ledger.addRecurring({ description: "x", amount: Amount.fromString("-10"), accountId: other.accountId, categoryId: food.id, dayOfMonth: 3 }))
    expect(onExpense._tag).toBe("InvalidRecurring")
    expect((yield* ledger.listRecurring).length).toBe(0)
    yield* ledger.addRecurring({ description: "Box", amount: Amount.fromString("-10"), accountId: checking.id, categoryId: food.id, dayOfMonth: 3 })
  }))
})

test("recurring: a stopped payment posts nothing more and keeps its past entries", async () => {
  await withLedger(Effect.gen(function*() {
    const { ledger, checking } = yield* setup
    const rent = yield* ledger.createCategory({ name: "Loyer", accountType: "Expense", currency: "EUR" })
    const r = yield* ledger.addRecurring({ description: "Loyer", amount: Amount.fromString("-800"), accountId: checking.id, categoryId: rent.id, dayOfMonth: 15 })
    const first = yield* ledger.processRecurring(new Date(Date.UTC(2027, 0, 20)))
    expect(first.count).toBeGreaterThan(0)
    yield* ledger.removeRecurring(r.id)
    expect((yield* ledger.listRecurring).length).toBe(0)
    const later = yield* ledger.processRecurring(new Date(Date.UTC(2027, 5, 20)))
    expect(later.count).toBe(0)
    expect((yield* ledger.listEntries).filter((e) => e.description === "Loyer").length).toBe(first.count)
    const again = yield* Effect.flip(ledger.removeRecurring(r.id))
    expect(again._tag).toBe("UnknownRecurring")
  }))
})

test("budgets: only on expense categories, and removable", async () => {
  await withLedger(Effect.gen(function*() {
    yield* setup
    const ledger = yield* Ledger
    const salary = yield* ledger.createCategory({ name: "Paie", accountType: "Income", currency: "EUR" })
    const onIncome = yield* Effect.flip(ledger.setBudget({ categoryId: salary.id, amount: Amount.fromString("100") }))
    expect(onIncome._tag).toBe("InvalidBudget")
    const food = yield* ledger.createCategory({ name: "Courses", accountType: "Expense", currency: "EUR" })
    const budget = yield* ledger.setBudget({ categoryId: food.id, amount: Amount.fromString("300") })
    yield* ledger.removeBudget(budget.id)
    expect((yield* ledger.listBudgets).length).toBe(0)
    const again = yield* Effect.flip(ledger.removeBudget(budget.id))
    expect(again._tag).toBe("UnknownBudget")
  }))
})

test("loan: the borrowed money lands on a bank account", async () => {
  await withLedger(Effect.gen(function*() {
    const { ledger } = yield* setup
    const card = yield* ledger.createAccount({ name: "Carte", type: "Liability", currency: "EUR" })
    const err = yield* Effect.flip(ledger.createLoan({ name: "Auto", principal: Amount.fromString("5000"), annualRate: Amount.fromString("0.03"), months: 24, accountId: card.id }))
    expect(err._tag).toBe("InvalidLoan")
  }))
})

test("recurring: processRecurring posts every due date once and advances nextDate", async () => {
  await withLedger(Effect.gen(function*() {
    const { ledger, checking } = yield* setup
    const food = yield* ledger.createCategory({ name: "Food", accountType: "Expense", currency: "EUR" })
    const r = yield* ledger.addRecurring({ description: "Rent", amount: Amount.fromString("-800"), accountId: checking.id, categoryId: food.id, dayOfMonth: 15 })
    const now = new Date(Date.UTC(2027, 1, 20)) // 2027-02-20
    const result = yield* ledger.processRecurring(now)
    expect(result.count).toBe(3) // 2026-12-15, 2027-01-15, 2027-02-15
    expect(result.entries.every((e) => e.description === "Rent")).toBe(true)
    // idempotent: nothing due anymore
    const again = yield* ledger.processRecurring(now)
    expect(again.count).toBe(0)
    const after = (yield* ledger.listRecurring).find((x) => x.id === r.id)!
    expect(after.nextDate.toISOString()).toBe("2027-03-15T00:00:00.000Z")
    // balances reflect the posted entries
    const balances = yield* ledger.balances
    const checkingBal = balances.find((b) => b.accountId === checking.id)!
    expect(Amount.format(checkingBal.balance)).toBe("-2400")
  }))
})

test("recurring: day 31 clamps to short months", async () => {
  const { nextOccurrence, advanceMonth } = await import("./Recurring.ts")
  // from 2027-01-30, day 31 -> 2027-01-31, then advance -> 2027-02-28
  const n = nextOccurrence(31, new Date(Date.UTC(2027, 0, 30)))
  expect(n.toISOString()).toBe("2027-01-31T00:00:00.000Z")
  expect(advanceMonth(n, 31).toISOString()).toBe("2027-02-28T00:00:00.000Z")
})

test("forecast projects recurring payments per month, cumulated from current balance (COBOL)", async () => {
  await withLedger(Effect.gen(function*() {
    const { ledger, checking } = yield* setup
    const food = yield* ledger.createCategory({ name: "Food", accountType: "Expense", currency: "EUR" })
    const salary = yield* ledger.createCategory({ name: "Salary", accountType: "Income", currency: "EUR" })
    yield* ledger.addRecurring({ description: "Rent", amount: Amount.fromString("-800"), accountId: checking.id, categoryId: food.id, dayOfMonth: 15 })
    yield* ledger.addRecurring({ description: "Salary", amount: Amount.fromString("2500"), accountId: checking.id, categoryId: salary.id, dayOfMonth: 1 })
    yield* ledger.importCsv({
      accountId: checking.id,
      csv: "date,description,amount\n2026-12-02,Groceries,-42.10"
    })
    const result = yield* ledger.forecast(new Date(Date.UTC(2027, 1, 28))) // 2027-02-28
    const checkingForecast = result.find((f) => f.accountId === checking.id)!
    expect(Amount.format(checkingForecast.currentBalance)).toBe("-42.1")
    // salary (day 1) starts next month; rent (day 15) starts this month
    expect(checkingForecast.projections.map((p) => p.month)).toEqual(["2026-12", "2027-01", "2027-02"])
    expect(Amount.format(checkingForecast.projections[0]!.delta)).toBe("-800")
    expect(Amount.format(checkingForecast.projections[1]!.delta)).toBe("1700")
    expect(Amount.format(checkingForecast.projections[2]!.balance)).toBe("2557.9")
  }))
})

test("loan: drawing posts a balanced entry and COBOL computes the schedule", async () => {
  await withLedger(Effect.gen(function*() {
    const { ledger, checking } = yield* setup
    const err = yield* Effect.flip(ledger.createLoan({ name: "x", principal: Amount.fromString("-100"), annualRate: Amount.fromString("0.06"), months: 12, accountId: checking.id }))
    expect(err._tag).toBe("InvalidLoan")
    const loan = yield* ledger.createLoan({ name: "Car", principal: Amount.fromString("10000"), annualRate: Amount.fromString("0.06"), months: 12, accountId: checking.id })
    expect(loan.schedule.length).toBe(12)
    expect(Amount.format(loan.schedule[11]!.balance)).toBe("0")
    const totalCapital = Amount.sumAll(loan.schedule.map((l) => l.capital))
    expect(Amount.format(totalCapital)).toBe("10000")
    const balances = yield* ledger.balances
    const byId = new Map(balances.map((b) => [b.accountId, Amount.format(b.balance)]))
    expect(byId.get(checking.id)).toBe("10000")
    expect(byId.get(loan.liabilityAccountId)).toBe("-10000")
  }))
})

test("loan: processLoans posts due installments, reduces the debt, is idempotent", async () => {
  await withLedger(Effect.gen(function*() {
    const { ledger, checking } = yield* setup
    const loan = yield* ledger.createLoan({ name: "Car", principal: Amount.fromString("10000"), annualRate: Amount.fromString("0.06"), months: 12, accountId: checking.id })
    // Installments fall due monthly on the drawing's day: one millisecond
    // before the 3rd due date only 2 are due, at the 3rd due date 3 are.
    const third = installmentDueDate(loan.startDate, 3)
    const early = yield* ledger.processLoans(new Date(third.getTime() - 1))
    expect(early.count).toBe(2)
    const now = third
    const rest = yield* ledger.processLoans(now)
    expect(rest.count).toBe(1)
    const result = { entries: [...early.entries, ...rest.entries] }
    const months = result.entries.map((e) => e.date.getUTCFullYear() * 12 + e.date.getUTCMonth())
    const startMonth = loan.startDate.getUTCFullYear() * 12 + loan.startDate.getUTCMonth()
    expect(months).toEqual([startMonth + 1, startMonth + 2, startMonth + 3])
    expect((yield* ledger.listLoans)[0]!.paidMonths).toBe(3)
    const again = yield* ledger.processLoans(now)
    expect(again.count).toBe(0)
    const balances = yield* ledger.balances
    const byId = new Map(balances.map((b) => [b.accountId, Amount.format(b.balance)]))
    // Constant payments of 860.66: capital 810.66 + 814.71 + 818.79 repaid.
    expect(result.entries.map((e) => Amount.format(e.postings.find((p) => p.accountId === checking.id)!.amount)))
      .toEqual(["-860.66", "-860.66", "-860.66"])
    expect(byId.get(loan.liabilityAccountId)).toBe("-7555.84")
    // checking = +10000 - 3 paiements (capital + intérêt)
    const paid = Amount.sumAll(result.entries.flatMap((e) => e.postings.filter((p) => p.accountId === checking.id).map((p) => p.amount)))
    expect(byId.get(checking.id)).toBe(Amount.format(Amount.sum(Amount.fromString("10000"), paid)))
  }))
})

test("loan: its drawing and repayments cannot be reversed, other entries can", async () => {
  await withLedger(Effect.gen(function*() {
    const { ledger, checking, expense } = yield* setup
    const loan = yield* ledger.createLoan({ name: "Car", principal: Amount.fromString("10000"), annualRate: Amount.fromString("0.06"), months: 12, accountId: checking.id })
    yield* ledger.processLoans(installmentDueDate(loan.startDate, 1))
    const entries = yield* ledger.listEntries
    const drawing = entries.find((e) => e.postings.some((p) => p.accountId === loan.liabilityAccountId && Amount.isNegative(p.amount)))!
    const repayment = entries.find((e) => e.postings.some((p) => p.accountId === loan.interestAccountId))!
    for (const entry of [drawing, repayment]) {
      const refused = yield* Effect.flip(ledger.reverse(entry.id))
      expect(refused._tag).toBe("InvalidEntry")
    }
    expect((yield* ledger.listEntries).length).toBe(entries.length)
    const groceries = yield* ledger.post({
      date: new Date(),
      description: "Groceries",
      postings: [
        { accountId: expense.id, amount: Amount.fromString("20") },
        { accountId: checking.id, amount: Amount.fromString("-20") }
      ]
    })
    const reversal = yield* ledger.reverse(groceries.id)
    expect(reversal.reverses).toBe(groceries.id)
    // A client cannot take a key of the ledger's own entries.
    for (const key of [`loan:${loan.id}:2`, "recurring:x:2026-01-01", "import:x:1"]) {
      const refused = yield* Effect.flip(ledger.post({
        date: new Date(),
        description: "Squat",
        idempotencyKey: key,
        postings: [
          { accountId: expense.id, amount: Amount.fromString("1") },
          { accountId: checking.id, amount: Amount.fromString("-1") }
        ]
      }))
      expect(refused._tag).toBe("InvalidEntry")
    }
    expect((yield* ledger.processLoans(installmentDueDate(loan.startDate, 2))).count).toBe(1)
  }))
})

test("spendingByCategory returns non-zero category totals for the month (COBOL)", async () => {
  await withLedger(Effect.gen(function*() {
    const { ledger, checking } = yield* setup
    yield* ledger.importCsv({
      accountId: checking.id,
      csv: "date,description,amount,category\n2026-12-02,Groceries,-42.10,Food\n2026-12-15,More food,-10,Food\n2026-12-03,Coffee,-3.50\n2026-11-30,Old,-99,Food"
    })
    const dec = yield* ledger.spendingByCategory("2026-12")
    const food = dec.find((c) => c.name === "Food")!
    const uncat = dec.find((c) => c.name === "Uncategorized")!
    expect(Amount.format(food.total)).toBe("52.1")
    expect(Amount.format(uncat.total)).toBe("3.5")
    const nov = yield* ledger.spendingByCategory("2026-11")
    expect(Amount.format(nov.find((c) => c.name === "Food")!.total)).toBe("99")
  }))
})

test("balances are exact for amounts that break floats", async () => {
  await withLedger(Effect.gen(function*() {
    const { ledger, checking, expense } = yield* setup
    for (const amount of ["0.1", "0.2"]) {
      yield* ledger.post({
        date: new Date("2026-12-06"),
        description: "Float trap",
        postings: [
          { accountId: checking.id, amount: Amount.fromString(amount) },
          { accountId: expense.id, amount: Amount.negate(Amount.fromString(amount)) }
        ]
      })
    }
    const balances = yield* ledger.balances
    const checkingBalance = balances.find((b) => b.accountId === checking.id)!
    expect(Amount.format(checkingBalance.balance)).toBe("0.3")
  }))
})

// Milestone 01 acceptance scenario (in-memory): checking 2000 + savings 500
// opening balances via equity, salary 2500, rent 850, groceries 42.50,
// transfer 300 checking→savings, then reversal of the groceries entry.
test("milestone 01 acceptance scenario", async () => {
  await withLedger(Effect.gen(function*() {
    const ledger = yield* Ledger
    const checking = yield* ledger.createAccount({ name: "Checking", type: "Asset", currency: "EUR" })
    const savings = yield* ledger.createAccount({ name: "Savings", type: "Asset", currency: "EUR" })
    const equity = yield* ledger.createAccount({ name: "Opening balances", type: "Equity", currency: "EUR" })
    const salary = yield* ledger.createCategory({ name: "Salary", accountType: "Income", currency: "EUR" })
    const rent = yield* ledger.createCategory({ name: "Rent", accountType: "Expense", currency: "EUR" })
    const groceries = yield* ledger.createCategory({ name: "Groceries", accountType: "Expense", currency: "EUR" })
    const post = (description: string, postings: ReadonlyArray<{ accountId: string; amount: string }>, categoryId?: string, idempotencyKey?: string) =>
      ledger.post({
        date: new Date("2026-12-06"),
        description,
        postings: postings.map((p) => ({ accountId: p.accountId, amount: Amount.fromString(p.amount) })),
        categoryId,
        idempotencyKey
      })
    yield* post("Opening checking", [{ accountId: checking.id, amount: "2000" }, { accountId: equity.id, amount: "-2000" }])
    yield* post("Opening savings", [{ accountId: savings.id, amount: "500" }, { accountId: equity.id, amount: "-500" }])
    yield* post("Salary", [{ accountId: checking.id, amount: "2500" }, { accountId: salary.accountId, amount: "-2500" }], salary.id, "op-salary")
    yield* post("Rent", [{ accountId: rent.accountId, amount: "850" }, { accountId: checking.id, amount: "-850" }], rent.id)
    const groc = yield* post("Groceries", [{ accountId: groceries.accountId, amount: "42.50" }, { accountId: checking.id, amount: "-42.50" }], groceries.id)
    yield* post("Transfer to savings", [{ accountId: savings.id, amount: "300" }, { accountId: checking.id, amount: "-300" }])

    const balanceOf = (id: string) =>
      Effect.map(ledger.balances, (bs) => Amount.format(bs.find((b) => b.accountId === id)?.balance ?? Amount.zero))
    expect(yield* balanceOf(checking.id)).toBe("3307.5")
    expect(yield* balanceOf(savings.id)).toBe("800")
    const summary = yield* ledger.summary
    expect(Amount.format(summary.income)).toBe("2500")
    expect(Amount.format(summary.expenses)).toBe("892.5")
    expect(Amount.format(summary.netWorth)).toBe("4107.5")

    // Duplicate submission of the same operation does not duplicate the entry.
    const again = yield* post("Salary", [{ accountId: checking.id, amount: "2500" }, { accountId: salary.accountId, amount: "-2500" }], salary.id, "op-salary")
    expect(again.id).toBe((yield* ledger.listEntries).find((e) => e.idempotencyKey === "op-salary")!.id)
    expect((yield* ledger.listEntries).filter((e) => e.idempotencyKey === "op-salary").length).toBe(1)

    // Reversal: original entry stays intact, a negated entry is posted.
    const reversal = yield* ledger.reverse(groc.id)
    expect(reversal.reverses).toBe(groc.id)
    expect(Amount.format(reversal.postings[0]!.amount)).toBe("-42.5")
    expect(yield* balanceOf(checking.id)).toBe("3350")
    expect(yield* balanceOf(savings.id)).toBe("800")
    const summary2 = yield* ledger.summary
    expect(Amount.format(summary2.expenses)).toBe("850")
    expect(Amount.format(summary2.netWorth)).toBe("4150")
    const all = yield* ledger.listEntries
    expect(all.some((e) => e.id === groc.id && e.reverses === undefined)).toBe(true)
    // Every journal entry remains balanced (COBOL-verified).
    const cobol = yield* Cobol
    for (const e of all) {
      const v = yield* cobol.validateEntry({ id: e.id, postings: e.postings.map((p) => ({ accountId: p.accountId, amount: Amount.format(p.amount) })) })
      expect(v.status).toBe("OK")
    }
  }))
})

test("importCsv is all-or-nothing and only accepts strict YYYY-MM-DD dates", async () => {
  await withLedger(Effect.gen(function*() {
    const { ledger, checking } = yield* setup
    for (const [bad, reason] of [
      ["2026-02-31,Ghost,-1", "invalid date"],
      ["03/04/2026,Ambiguous,-1", "invalid date"],
      ["2026-12-02,Too precise,-1.23456", "invalid amount"],
      ["2026-12-02,Zero,0", "non-zero"]
    ] as const) {
      const csv = ["date,description,amount", "2026-12-01,Fine,-10", bad].join("\n")
      const error = yield* Effect.flip(ledger.importCsv({ accountId: checking.id, csv }))
      expect(error._tag).toBe("CsvImportError")
      if (error._tag === "CsvImportError") {
        expect(error.line).toBe(3)
        expect(error.reason).toContain(reason)
      }
    }
    // The valid first line of each rejected file was not posted.
    expect((yield* ledger.listEntries).length).toBe(0)
    // A byte order mark before the header is tolerated.
    const ok = yield* ledger.importCsv({ accountId: checking.id, csv: "﻿date,description,amount\n2026-12-01,Fine,-10" })
    expect(ok.count).toBe(1)
    expect((yield* ledger.listEntries).length).toBe(1)
  }))
})

test("concurrent submissions with the same idempotency key post one entry", async () => {
  await withLedger(Effect.gen(function*() {
    const { ledger, checking, expense } = yield* setup
    const submit = ledger.post({
      date: new Date("2026-12-06"),
      description: "Once",
      idempotencyKey: "op-1",
      postings: [
        { accountId: checking.id, amount: Amount.fromString("-5") },
        { accountId: expense.id, amount: Amount.fromString("5") }
      ]
    })
    const results = yield* Effect.all([submit, submit, submit], { concurrency: "unbounded" })
    expect(new Set(results.map((e) => e.id)).size).toBe(1)
    expect((yield* ledger.listEntries).length).toBe(1)
  }))
})

test("concurrent recurring runs never double-post an occurrence", async () => {
  await withLedger(Effect.gen(function*() {
    const { ledger, checking } = yield* setup
    const rent = yield* ledger.createCategory({ name: "Rent", accountType: "Expense", currency: "EUR" })
    const payment = yield* ledger.addRecurring({ description: "Rent", amount: Amount.fromString("-850"), accountId: checking.id, categoryId: rent.id, dayOfMonth: 5 })
    const now = advanceMonth(payment.nextDate, 5)
    const runs = yield* Effect.all([ledger.processRecurring(now), ledger.processRecurring(now)], { concurrency: "unbounded" })
    const entries = yield* ledger.listEntries
    expect(entries.length).toBe(2)
    expect(runs[0]!.count + runs[1]!.count).toBe(2)
  }))
})

test("loan: principal and rate that amortize.cob would truncate are rejected", async () => {
  await withLedger(Effect.gen(function*() {
    const { ledger, checking } = yield* setup
    const make = (principal: string, annualRate: string) =>
      Effect.flip(ledger.createLoan({ name: "x", principal: Amount.fromString(principal), annualRate: Amount.fromString(annualRate), months: 12, accountId: checking.id }))
    expect((yield* make("100.123", "0.05"))._tag).toBe("InvalidLoan")
    expect((yield* make("100", "5"))._tag).toBe("InvalidLoan")
    expect((yield* make("100", "-0.01"))._tag).toBe("InvalidLoan")
    expect((yield* make("100", "0.0000001"))._tag).toBe("InvalidLoan")
    // Nothing was created by the rejected loans.
    expect((yield* ledger.listAccounts).length).toBe(4)
  }))
})

test("spendingByCategory sorts by amount, not by text", async () => {
  await withLedger(Effect.gen(function*() {
    const { ledger, checking } = yield* setup
    const csv = ["2026-12-01,a,-9,Small", "2026-12-01,b,-10,Big", "2026-12-01,c,-100,Huge"].join("\n")
    yield* ledger.importCsv({ accountId: checking.id, csv })
    const spending = yield* ledger.spendingByCategory("2026-12")
    expect(spending.map((c) => c.name)).toEqual(["Huge", "Big", "Small"])
  }))
})

test("forecast clamps day 31 to each month's real length", async () => {
  await withLedger(Effect.gen(function*() {
    const cobol = yield* Cobol
    const rows = yield* cobol.forecastFromCsv("R,acc,-1,31,2026-02-28", "2026-03-30")
    // The March occurrence falls on the 31st, after the until date.
    expect(rows.map((r) => r.month)).toEqual(["2026-02"])
  }))
})

test("forecast includes the loan installments not posted yet", async () => {
  await withLedger(Effect.gen(function*() {
    const { ledger, checking } = yield* setup
    const loan = yield* ledger.createLoan({ name: "Car", principal: Amount.fromString("10000"), annualRate: Amount.fromString("0.06"), months: 12, accountId: checking.id })
    yield* ledger.processLoans(installmentDueDate(loan.startDate, 1))
    const result = yield* ledger.forecast(installmentDueDate(loan.startDate, 3))
    const monthOf = (n: number) => installmentDueDate(loan.startDate, n).toISOString().slice(0, 7)
    const of = (accountId: string) =>
      result.find((f) => f.accountId === accountId)!.projections.map((p) => [p.month, Amount.format(p.delta)])
    // Installment 1 is posted: only 2 and 3 are projected.
    expect(of(checking.id)).toEqual([[monthOf(2), "-860.66"], [monthOf(3), "-860.66"]])
    expect(of(loan.liabilityAccountId)).toEqual([[monthOf(2), "814.71"], [monthOf(3), "818.79"]])
    expect(of(loan.interestAccountId)).toEqual([[monthOf(2), "45.95"], [monthOf(3), "41.87"]])
  }))
})

test("a rejected import creates no category", async () => {
  await withLedger(Effect.gen(function*() {
    const { ledger } = yield* setup
    const food = yield* ledger.createCategory({ name: "Food", accountType: "Expense", currency: "EUR" })
    const before = (yield* ledger.listCategories).map((c) => c.name).sort()
    // Importing into the Food account itself: the Food row would post twice
    // on the same account, after a row planning a brand-new category.
    const error = yield* Effect.flip(ledger.importCsv({
      accountId: food.accountId,
      csv: "date,description,amount,category\n2026-11-03,Cinema,-12,Brand new\n2026-11-04,Market,-30,food"
    }))
    expect(error._tag).toBe("InvalidEntry")
    expect((yield* ledger.listCategories).map((c) => c.name).sort()).toEqual(before)
    expect((yield* ledger.listEntries).length).toBe(0)
  }))
})

test("a loan whose installments would not fit an amount is refused", async () => {
  await withLedger(Effect.gen(function*() {
    const { ledger, checking } = yield* setup
    const error = yield* Effect.flip(ledger.createLoan({
      name: "Huge",
      principal: Amount.fromString("999999999999.99"),
      annualRate: Amount.fromString("0.999999"),
      months: 1200,
      accountId: checking.id
    }))
    expect(error._tag).toBe("InvalidLoan")
    expect((yield* ledger.listLoans).length).toBe(0)
  }))
})

test("a loan too small for its duration is refused instead of ending with a negative repayment", async () => {
  await withLedger(Effect.gen(function*() {
    const { ledger, checking } = yield* setup
    // 0.09: the last month would be negative; 0.11: it would repay nothing.
    for (const [principal, annualRate] of [["0.09", "0"], ["0.09", "0.06"], ["0.11", "0"]] as const) {
      const error = yield* Effect.flip(ledger.createLoan({
        name: "Tiny",
        principal: Amount.fromString(principal),
        annualRate: Amount.fromString(annualRate),
        months: 12,
        accountId: checking.id
      }))
      expect(error._tag).toBe("InvalidLoan")
    }
    const ok = yield* ledger.createLoan({ name: "Small", principal: Amount.fromString("0.12"), annualRate: Amount.fromString("0"), months: 12, accountId: checking.id })
    expect(ok.schedule.every((line) => Amount.isPositive(line.capital))).toBe(true)
    expect((yield* ledger.listLoans).map((l) => l.name)).toEqual(["Small"])
  }))
})

test("trial balance: debits equal credits, per account and in total (COBOL)", async () => {
  await withLedger(Effect.gen(function*() {
    const { ledger, checking } = yield* setup
    yield* ledger.importCsv({
      accountId: checking.id,
      csv: "date,description,amount,category\n2026-11-01,Salaire,2500,Paie\n2026-11-03,Marché,-42.5,Courses\n2026-11-05,Remboursement,12.5,Courses"
    })
    const trial = yield* ledger.trialBalance
    expect(trial.balanced).toBe(true)
    expect(Amount.format(trial.totalDebits)).toBe("2555")
    expect(Amount.format(trial.totalCredits)).toBe("2555")
    const of = (name: string) => trial.lines.find((l) => l.name === name)!
    expect([of("Courses").debits, of("Courses").credits, of("Courses").balance].map(Amount.format)).toEqual(["42.5", "12.5", "30"])
    expect([of(checking.name).debits, of(checking.name).credits].map(Amount.format)).toEqual(["2512.5", "42.5"])
    // Every account is listed, even without postings.
    expect(trial.lines.length).toBe((yield* ledger.listAccounts).length)
  }))
})

const frenchStatement = (rows: ReadonlyArray<string>) => ["Date;Libellé;Débit;Crédit", ...rows].join("\n")

test("import: re-importing an overlapping statement posts only the new rows", async () => {
  await withLedger(Effect.gen(function*() {
    const { ledger, checking } = yield* setup
    const november = frenchStatement([
      "03/11/2026;CB MARCHE;12,50;",
      "03/11/2026;CB MARCHE;12,50;",
      "04/11/2026;VIR PAIE;;2 500,00"
    ])
    const first = yield* ledger.importCsv({ accountId: checking.id, csv: november })
    expect([first.count, first.skipped]).toEqual([3, 0])
    const overlapping = frenchStatement([
      "03/11/2026;CB MARCHE;12,50;",
      "03/11/2026;CB MARCHE;12,50;",
      "04/11/2026;VIR PAIE;;2 500,00",
      "05/11/2026;CB BOULANGERIE;3,20;"
    ])
    const preview = yield* ledger.previewImport({ accountId: checking.id, csv: overlapping })
    expect([preview.total, preview.alreadyImported]).toEqual([4, 3])
    expect(preview.rows.map((r) => r.alreadyImported)).toEqual([true, true, true, false])
    const second = yield* ledger.importCsv({ accountId: checking.id, csv: overlapping })
    expect([second.count, second.skipped]).toEqual([1, 3])
    const balance = (yield* ledger.balances).find((b) => b.accountId === checking.id)!
    expect(Amount.format(balance.balance)).toBe("2471.8")
  }))
})

test("import: the same statement imported twice at once posts every row once", async () => {
  await withLedger(Effect.gen(function*() {
    const { ledger, checking } = yield* setup
    const csv = frenchStatement(["03/11/2026;CB MARCHE;12,50;", "04/11/2026;VIR PAIE;;2 500,00"])
    const results = yield* Effect.all(
      [ledger.importCsv({ accountId: checking.id, csv }), ledger.importCsv({ accountId: checking.id, csv })],
      { concurrency: 2 }
    )
    expect(results.reduce((n, r) => n + r.count, 0)).toBe(2)
    expect((yield* ledger.listEntries).length).toBe(2)
  }))
})

test("import: an explicit format overrides the detected one", async () => {
  await withLedger(Effect.gen(function*() {
    const { ledger, checking } = yield* setup
    const csv = "when;what;how much\n03/11/2026;Marché;-12,5"
    const preview = yield* ledger.previewImport({ accountId: checking.id, csv })
    const result = yield* ledger.importCsv({
      accountId: checking.id,
      csv,
      format: { ...preview.format, descriptionColumn: 1, amountColumn: 2 }
    })
    expect(result.entries.map((e) => e.description)).toEqual(["Marché"])
    const unreadable = yield* Effect.flip(ledger.previewImport({ accountId: checking.id, csv: "a;b\nc;d" }))
    expect(unreadable._tag).toBe("CsvImportError")
  }))
})

test("rules: imported rows without a category take the most specific matching rule", async () => {
  await withLedger(Effect.gen(function*() {
    const { ledger, checking } = yield* setup
    const groceries = yield* ledger.createCategory({ name: "Courses", accountType: "Expense", currency: "EUR" })
    const dining = yield* ledger.createCategory({ name: "Restaurants", accountType: "Expense", currency: "EUR" })
    yield* ledger.setRule({ pattern: "carrefour", categoryId: groceries.id })
    yield* ledger.setRule({ pattern: "Carrefour Café", categoryId: dining.id })
    const csv = "Date;Libellé;Montant;Catégorie\n" + [
      "03/11/2026;CB CARREFOUR MARNEGRISE;-42,10;",
      "04/11/2026;CB CARREFOUR CAFE;-3,80;",
      "05/11/2026;CB LIBRAIRIE;-18,90;",
      "06/11/2026;CB CARREFOUR;-9,99;Loisirs"
    ].join("\n")
    const preview = yield* ledger.previewImport({ accountId: checking.id, csv })
    expect(preview.rows.map((r) => r.category)).toEqual(["Courses", "Restaurants", "Uncategorized", "Loisirs"])
    const result = yield* ledger.importCsv({ accountId: checking.id, csv })
    expect(result.entries.map((e) => e.categoryId)).toEqual([
      groceries.id,
      dining.id,
      expect.any(String),
      expect.any(String)
    ])
    const spent = (yield* ledger.balances).find((b) => b.accountId === groceries.accountId)!
    expect(Amount.format(spent.balance)).toBe("42.1")
  }))
})

test("rules: one rule per pattern, whatever its case or accents", async () => {
  await withLedger(Effect.gen(function*() {
    const { ledger } = yield* setup
    const groceries = yield* ledger.createCategory({ name: "Courses", accountType: "Expense", currency: "EUR" })
    const dining = yield* ledger.createCategory({ name: "Restaurants", accountType: "Expense", currency: "EUR" })
    const first = yield* ledger.setRule({ pattern: "Café du port", categoryId: groceries.id })
    const again = yield* ledger.setRule({ pattern: "CAFE  DU PORT", categoryId: dining.id })
    expect(again.id).toBe(first.id)
    expect(yield* ledger.listRules).toEqual([{ id: first.id, pattern: "CAFE  DU PORT", categoryId: dining.id }])
    yield* ledger.removeRule(first.id)
    expect(yield* ledger.listRules).toEqual([])
  }))
})

test("rules: refused for an unknown category, a too short pattern or an unknown rule", async () => {
  await withLedger(Effect.gen(function*() {
    const { ledger } = yield* setup
    const groceries = yield* ledger.createCategory({ name: "Courses", accountType: "Expense", currency: "EUR" })
    expect((yield* Effect.flip(ledger.setRule({ pattern: "carrefour", categoryId: "nope" })))._tag).toBe("UnknownCategory")
    expect((yield* Effect.flip(ledger.setRule({ pattern: "é ", categoryId: groceries.id })))._tag).toBe("InvalidRule")
    expect((yield* Effect.flip(ledger.removeRule("nope")))._tag).toBe("UnknownRule")
  }))
})
