import { Effect } from "effect"
import type { Account } from "../Account.ts"
import * as Amount from "../Amount.ts"
import type { JournalEntry } from "../Entry.ts"
import { InvalidLoan, type Loan, type NewLoan, drawingKey, installmentDueDate, installmentKey, validateNewLoan } from "../Loan.ts"
import {
  InvalidRecurring,
  type NewRecurringPayment,
  type RecurringPayment,
  UnknownRecurring,
  advanceMonth,
  nextOccurrence,
  occurrenceKey
} from "../Recurring.ts"
import { type LedgerCore, orFail } from "./Core.ts"

// Money that moves on its own: recurring payments and loans. Each due
// occurrence carries its own idempotency key, so concurrent runs never post
// it twice.
export const makeSchedules = (
  { cobol, findOrCreateCategory, recordValidated, repository, requireAccount, requireCategory }: LedgerCore
) => {
  // Money moves on a bank account or a debt, so never on the category's own
  // (expense or income) account: such a payment would post two postings on
  // one account and block every due occurrence processed with it.
  const addRecurring = (input: NewRecurringPayment) =>
    Effect.gen(function*() {
      const account = yield* requireAccount(input.accountId)
      yield* requireCategory(input.categoryId)
      if (account.type !== "Asset" && account.type !== "Liability") {
        return yield* new InvalidRecurring({ reason: "a recurring payment moves money on a bank account or a debt" })
      }
      if (Amount.isZero(input.amount)) return yield* new InvalidRecurring({ reason: "amount must be non-zero" })
      const payment: RecurringPayment = {
        id: crypto.randomUUID(),
        ...input,
        nextDate: nextOccurrence(input.dayOfMonth, new Date())
      }
      yield* repository.insertRecurring(payment)
      return payment
    })

  // One entry per due date (nextDate <= now). Every due occurrence is
  // built, then all of them are validated in one validate.cob run, then
  // recorded one by one (each write also moves the payment's next date, so a
  // crash in the middle resumes where it was).
  const processRecurring = (now: Date = new Date()) =>
    Effect.gen(function*() {
      const payments = yield* repository.listRecurring
      const categories = new Map((yield* repository.listCategories).map((c) => [c.id, c]))
      const due: Array<{ readonly entry: JournalEntry; readonly paymentId: string; readonly following: Date }> = []
      for (const payment of payments) {
        const category = categories.get(payment.categoryId)
        if (category === undefined) continue
        let date = payment.nextDate
        while (date.getTime() <= now.getTime()) {
          const following = advanceMonth(date, payment.dayOfMonth)
          due.push({
            paymentId: payment.id,
            following,
            entry: {
              id: crypto.randomUUID(),
              date,
              description: payment.description,
              postings: [
                { accountId: payment.accountId, amount: payment.amount },
                { accountId: category.accountId, amount: Amount.negate(payment.amount) }
              ],
              categoryId: payment.categoryId,
              idempotencyKey: occurrenceKey(payment.id, date)
            }
          })
          date = following
        }
      }
      return yield* recordValidated(due, ({ entry, paymentId, following }) =>
        repository.recordOccurrence(entry, paymentId, following))
    })

  // A loan: validated and amortized by COBOL first, then its liability
  // account, schedule and drawing entry (+principal on the asset account,
  // -principal on the liability) are stored together.
  const createLoan = (input: NewLoan) =>
    Effect.gen(function*() {
      const asset = yield* requireAccount(input.accountId)
      // The borrowed money lands on a bank account.
      if (asset.type !== "Asset") {
        return yield* new InvalidLoan({ reason: "a loan is paid into a bank account" })
      }
      const invalid = validateNewLoan(input)
      if (invalid !== undefined) return yield* invalid
      const schedule = yield* cobol.amortize(Amount.format(input.principal), Amount.format(input.annualRate), input.months)
      // A huge principal at an extreme rate gives installments beyond what
      // an Amount (and a posting) can hold: refuse the loan up front.
      if (schedule.some((line) => !Amount.isValidMoney(line.payment) || !Amount.isValidMoney(line.interest))) {
        return yield* new InvalidLoan({ reason: "installments would exceed the largest supported amount" })
      }
      // A principal of a few cents over many months rounds the payment up
      // so far that the last month would repay nothing, or pay capital
      // back to the borrower: every month must repay some capital.
      if (schedule.some((line) => !Amount.isPositive(line.capital))) {
        return yield* new InvalidLoan({ reason: "principal too small for that many months" })
      }
      const interestCategory = yield* findOrCreateCategory("Loan interest", "Expense", asset.currency)
      const liabilityAccount: Account = {
        id: crypto.randomUUID(),
        name: `Loan: ${input.name}`,
        type: "Liability",
        currency: asset.currency
      }
      const loan: Loan = {
        id: crypto.randomUUID(),
        name: input.name,
        assetAccountId: asset.id,
        liabilityAccountId: liabilityAccount.id,
        interestAccountId: interestCategory.accountId,
        principal: input.principal,
        annualRate: input.annualRate,
        months: input.months,
        startDate: new Date(),
        schedule,
        paidMonths: 0
      }
      const drawing: JournalEntry = {
        id: crypto.randomUUID(),
        date: loan.startDate,
        description: `Loan drawn: ${input.name}`,
        postings: [
          { accountId: asset.id, amount: input.principal },
          { accountId: liabilityAccount.id, amount: Amount.negate(input.principal) }
        ],
        idempotencyKey: drawingKey(loan.id)
      }
      // The liability account does not exist yet: validate the drawing's
      // amounts and balance directly with COBOL.
      const validation = yield* cobol.validateEntry({
        id: drawing.id,
        postings: drawing.postings.map((p) => ({ accountId: p.accountId, amount: Amount.format(p.amount) }))
      })
      if (validation.status !== "OK") {
        return yield* new InvalidLoan({ reason: validation.reason ?? validation.status })
      }
      yield* repository.insertLoan(loan, liabilityAccount, drawing)
      return loan
    })

  // One entry per due installment (monthly from the drawing date);
  // validated together, recorded in order.
  const processLoans = (now: Date = new Date()) =>
    Effect.gen(function*() {
      const loans = yield* repository.listLoans
      const due: Array<{ readonly entry: JournalEntry; readonly loanId: string; readonly installment: number }> = []
      for (const loan of loans) {
        for (let installment = loan.paidMonths + 1; installment <= loan.months; installment++) {
          const date = installmentDueDate(loan.startDate, installment)
          const line = loan.schedule[installment - 1]
          if (date.getTime() > now.getTime() || line === undefined) break
          due.push({
            loanId: loan.id,
            installment,
            entry: {
              id: crypto.randomUUID(),
              date,
              description: `Loan repayment: ${loan.name} (month ${line.month})`,
              postings: [
                { accountId: loan.liabilityAccountId, amount: line.capital },
                { accountId: loan.interestAccountId, amount: line.interest },
                { accountId: loan.assetAccountId, amount: Amount.negate(Amount.sum(line.capital, line.interest)) }
              ],
              idempotencyKey: installmentKey(loan.id, installment)
            }
          })
        }
      }
      return yield* recordValidated(due, ({ entry, loanId, installment }) =>
        repository.recordInstallment(entry, loanId, installment))
    })

  return {
    addRecurring,
    listRecurring: repository.listRecurring,
    // Stops a recurring payment; the entries it already posted stay.
    removeRecurring: (paymentId: string) =>
      orFail(repository.deleteRecurring(paymentId), () => new UnknownRecurring({ recurringId: paymentId })),
    processRecurring,
    createLoan,
    listLoans: repository.listLoans,
    processLoans
  }
}
