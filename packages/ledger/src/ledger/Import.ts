import { Array as Arr, Effect } from "effect"
import type { Account } from "../Account.ts"
import * as Amount from "../Amount.ts"
import type { Category } from "../Category.ts"
import type { JournalEntry } from "../Entry.ts"
import { IMPORT_PREVIEW_ROWS } from "../Reports.ts"
import { ruleMatcher } from "../Rule.ts"
import {
  CsvImportError,
  type StatementFormat,
  type StatementRow,
  UnreadableStatement,
  detectFormat,
  readStatement,
  rowKeys
} from "../Statement.ts"
import type { LedgerCore } from "./Core.ts"

export interface StatementInput {
  readonly accountId: string
  readonly csv: string
  readonly format?: StatementFormat | undefined
}

const UNCATEGORIZED = "Uncategorized"

// The rows of a statement, read with the given or the detected format.
const statementOf = (input: StatementInput) => {
  const format = input.format ?? detectFormat(input.csv)
  if (format instanceof UnreadableStatement) return new CsvImportError({ line: 0, reason: format.reason })
  const statement = readStatement(input.csv, format)
  return statement instanceof CsvImportError ? statement : { format, ...statement }
}

// Bank statements: previewed, then imported all or nothing.
export const makeImport = ({ repository, requireAccount, validateAgainst }: LedgerCore) => {
  // The statement's rows with their idempotency keys, split into the
  // ones already imported on the account and the new ones.
  const sortRows = (accountId: string, rows: ReadonlyArray<StatementRow>) => {
    const keys = rowKeys(accountId, rows)
    return Effect.map(repository.findTakenKeys(keys), (taken) =>
      rows.map((row, i) => ({ row, key: keys[i]!, alreadyImported: taken.has(keys[i]!) })))
  }

  // The category name of each row: the statement's own category column
  // first, then the rules on the description, else Uncategorized.
  const categoryNamer = Effect.gen(function*() {
    const rules = yield* repository.listRules
    const categories = yield* repository.listCategories
    const names = new Map(categories.map((c) => [c.id, c.name]))
    const named = rules.flatMap((rule) => {
      const name = names.get(rule.categoryId)
      return name === undefined ? [] : [{ ...rule, name }]
    })
    const match = ruleMatcher(named)
    return (row: StatementRow): string => row.category ?? match(row.description)?.name ?? UNCATEGORIZED
  })

  const previewImport = (input: StatementInput) =>
    Effect.gen(function*() {
      const statement = statementOf(input)
      if (statement instanceof CsvImportError) return yield* statement
      yield* requireAccount(input.accountId)
      const sorted = yield* sortRows(input.accountId, statement.rows)
      const categoryOf = yield* categoryNamer
      return {
        format: statement.format,
        columns: statement.columns,
        rows: sorted.slice(0, IMPORT_PREVIEW_ROWS).map(({ row, alreadyImported }) => ({
          line: row.line,
          date: row.date,
          description: row.description,
          amount: row.amount,
          category: categoryOf(row),
          alreadyImported
        })),
        total: sorted.length,
        alreadyImported: sorted.filter((s) => s.alreadyImported).length
      }
    })

  // One statement row becomes one balanced entry: the account moves by
  // `amount`, the category's account by `-amount`. Every row is read and
  // validated before anything is stored. Each row carries an idempotency
  // key derived from its content, so importing an overlapping statement
  // again, even concurrently, posts only the rows not imported yet.
  const importCsv = (input: StatementInput) =>
    Effect.gen(function*() {
      const statement = statementOf(input)
      if (statement instanceof CsvImportError) return yield* statement
      const account = yield* requireAccount(input.accountId)
      const sorted = yield* sortRows(account.id, statement.rows)
      const fresh = sorted.filter((s) => !s.alreadyImported)
      const skipped = sorted.length - fresh.length
      if (fresh.length === 0) return { count: 0, entries: [], skipped }
      const categoryOf = yield* categoryNamer
      const accounts = yield* repository.listAccounts
      const categories = yield* repository.listCategories
      // Categories are matched by name, case-insensitively. Missing ones
      // are only planned here: nothing is written before every row is valid.
      const byName = new Map(categories.map((c) => [c.name.toLowerCase(), c]))
      const planned = new Map<string, { readonly category: Category; readonly account: Account }>()
      const categoryFor = (name: string, amount: Amount.Amount): Category => {
        const key = name.toLowerCase()
        const known = byName.get(key) ?? planned.get(key)?.category
        if (known !== undefined) return known
        const accountId = crypto.randomUUID()
        const category: Category = { id: crypto.randomUUID(), name, accountId }
        planned.set(key, {
          category,
          account: { id: accountId, name, type: Amount.isNegative(amount) ? "Expense" : "Income", currency: account.currency }
        })
        return category
      }
      const entries = fresh.map(({ row, key }): JournalEntry => {
        const category = categoryFor(categoryOf(row), row.amount)
        return {
          id: crypto.randomUUID(),
          date: row.date,
          description: row.description,
          postings: [
            { accountId: account.id, amount: row.amount },
            { accountId: category.accountId, amount: Amount.negate(row.amount) }
          ],
          categoryId: category.id,
          idempotencyKey: key
        }
      })
      const plannedList = [...planned.values()]
      yield* validateAgainst(
        entries,
        new Set([...accounts.map((a) => a.id), ...plannedList.map((p) => p.account.id)]),
        new Set([...categories.map((c) => c.id), ...plannedList.map((p) => p.category.id)])
      )
      // A concurrent request may have created a category with the same
      // name meanwhile: the stored one is used instead of the planned one.
      const replaced = new Map<string, Category>()
      for (const { category, account: categoryAccount } of plannedList) {
        const stored = (yield* repository.insertCategory(category, categoryAccount)).category
        if (stored.id !== category.id) replaced.set(category.id, stored)
      }
      const finalEntries = entries.map((entry) => {
        const stored = entry.categoryId !== undefined ? replaced.get(entry.categoryId) : undefined
        if (stored === undefined) return entry
        const plannedAccountId = entry.postings[1]!.accountId
        return {
          ...entry,
          categoryId: stored.id,
          postings: entry.postings.map((p) => p.accountId === plannedAccountId ? { ...p, accountId: stored.accountId } : p)
        }
      })
      const stored = Arr.isReadonlyArrayNonEmpty(finalEntries) ? yield* repository.insertEntries(finalEntries) : []
      // A concurrent import of the same rows stored them first: those
      // come back as the entries already stored and count as skipped.
      const created = stored.filter((entry, i) => entry.id === finalEntries[i]!.id)
      return { count: created.length, entries: created, skipped: skipped + stored.length - created.length }
    })

  return { previewImport, importCsv }
}
