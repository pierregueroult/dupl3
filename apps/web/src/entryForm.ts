import { type AccountType, Amount, type CategoryRule, isPositive, ruleMatcher } from "@dupl3/ledger"
import { Schema } from "effect"

export type EntryKind = "expense" | "income" | "transfer"

export interface EntryForm {
  readonly kind: EntryKind
  readonly amount: string
  readonly accountId: string
  // Transfer destination.
  readonly otherAccountId: string
  // Expense or income category: its backing account is the counterpart.
  readonly categoryAccountId: string | undefined
}

export type BuiltPostings =
  | { readonly _tag: "Postings"; readonly postings: ReadonlyArray<{ readonly accountId: string; readonly amount: string }> }
  | { readonly _tag: "Invalid"; readonly reason: string }

const invalid = (reason: string): BuiltPostings => ({ _tag: "Invalid", reason })

// "12,50", " 12.5 " -> "12.5"; a sign is refused: the kind gives the direction.
export const normalizeAmount = (input: string): string | undefined => {
  const text = input.trim().replace(",", ".")
  if (!/^\d+(\.\d+)?$/.test(text)) return undefined
  const decoded = Schema.decodeUnknownOption(Amount)(text)
  return decoded._tag === "Some" && isPositive(decoded.value) ? text : undefined
}

// The balanced postings of an ordinary operation: the user never types
// debits and credits.
export const buildPostings = (form: EntryForm): BuiltPostings => {
  const amount = normalizeAmount(form.amount)
  if (amount === undefined) return invalid("Enter a positive amount, e.g. 12.50 (at most 4 decimals).")
  if (form.accountId === "") return invalid("Choose an account.")
  const negative = `-${amount}`
  switch (form.kind) {
    case "transfer":
      if (form.otherAccountId === "") return invalid("Choose the destination account.")
      if (form.otherAccountId === form.accountId) return invalid("A transfer needs two different accounts.")
      return { _tag: "Postings", postings: [{ accountId: form.otherAccountId, amount }, { accountId: form.accountId, amount: negative }] }
    case "income":
      if (form.categoryAccountId === undefined) return invalid("Choose a category.")
      return { _tag: "Postings", postings: [{ accountId: form.accountId, amount }, { accountId: form.categoryAccountId, amount: negative }] }
    case "expense":
      if (form.categoryAccountId === undefined) return invalid("Choose a category.")
      return { _tag: "Postings", postings: [{ accountId: form.categoryAccountId, amount }, { accountId: form.accountId, amount: negative }] }
  }
}

export interface Suggestion {
  readonly categoryId: string
  readonly kind: "expense" | "income"
  // The pattern of the rule that matched, shown to the user.
  readonly pattern: string
}

// The category a rule gives a description, and the kind its account implies.
// Derived on every render rather than stored, so rules that load after the
// first keystroke still apply.
export const suggestCategory = (
  description: string,
  rules: ReadonlyArray<CategoryRule>,
  categories: ReadonlyArray<{ readonly id: string; readonly accountId: string }>,
  accounts: ReadonlyArray<{ readonly id: string; readonly type: AccountType }>
): Suggestion | undefined => {
  const rule = ruleMatcher(rules)(description)
  const category = rule === undefined ? undefined : categories.find((c) => c.id === rule.categoryId)
  if (rule === undefined || category === undefined) return undefined
  const income = accounts.find((a) => a.id === category.accountId)?.type === "Income"
  return { categoryId: category.id, kind: income ? "income" : "expense", pattern: rule.pattern }
}
