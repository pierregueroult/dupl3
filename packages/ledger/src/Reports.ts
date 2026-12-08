import { Schema } from "effect"
import { Amount } from "./Amount.ts"
import { JournalEntry } from "./Entry.ts"

// Read models computed by the ledger. They are schemas so the API encodes
// them and the web client decodes them from one single definition.

export const AccountBalance = Schema.Struct({
  accountId: Schema.String,
  balance: Amount
})
export type AccountBalance = typeof AccountBalance.Type

export const CategoryTotal = Schema.Struct({
  categoryId: Schema.String,
  name: Schema.String,
  total: Amount
})
export type CategoryTotal = typeof CategoryTotal.Type

export const LedgerSummary = Schema.Struct({
  assets: Amount,
  liabilities: Amount,
  equity: Amount,
  income: Amount,
  expenses: Amount,
  netWorth: Amount,
  byCategory: Schema.Array(CategoryTotal)
})
export type LedgerSummary = typeof LedgerSummary.Type

export const ReconciliationStatus = Schema.Struct({
  accountId: Schema.String,
  reconciledBalance: Amount,
  pendingBalance: Amount,
  pendingCount: Schema.Int
})
export type ReconciliationStatus = typeof ReconciliationStatus.Type

export const ForecastMonth = Schema.Struct({
  month: Schema.String,
  delta: Amount,
  balance: Amount
})
export type ForecastMonth = typeof ForecastMonth.Type

export const AccountForecast = Schema.Struct({
  accountId: Schema.String,
  name: Schema.String,
  currentBalance: Amount,
  projections: Schema.Array(ForecastMonth)
})
export type AccountForecast = typeof AccountForecast.Type

// Entries created by an import or by processing due recurring payments and
// loan installments.
export const PostedEntries = Schema.Struct({
  count: Schema.Int,
  entries: Schema.Array(JournalEntry)
})
export type PostedEntries = typeof PostedEntries.Type

// Trial balance (balance de vérification): debits and credits per account and
// in total. A sound ledger has equal total debits and credits.
export const TrialBalanceLine = Schema.Struct({
  accountId: Schema.String,
  name: Schema.String,
  type: Schema.String,
  debits: Amount,
  credits: Amount,
  balance: Amount
})
export type TrialBalanceLine = typeof TrialBalanceLine.Type

export const TrialBalance = Schema.Struct({
  lines: Schema.Array(TrialBalanceLine),
  totalDebits: Amount,
  totalCredits: Amount,
  balanced: Schema.Boolean
})
export type TrialBalance = typeof TrialBalance.Type
