import { Schema } from "effect"
import * as Amount from "./Amount.ts"
import { parseIsoDay } from "./Day.ts"
import { MAX_LABEL_LENGTH } from "./Label.ts"

// Bank statements as banks export them: the separator, the date and number
// conventions and the columns vary, so a statement is read with a format,
// detected from the file and adjustable by the user.

export const Delimiter = Schema.Literals([",", ";", "\t"])
export type Delimiter = typeof Delimiter.Type

export const DateFormat = Schema.Literals(["YYYY-MM-DD", "DD/MM/YYYY"])
export type DateFormat = typeof DateFormat.Type

export const DecimalSeparator = Schema.Literals([".", ","])
export type DecimalSeparator = typeof DecimalSeparator.Type

// Statements are a handful of columns wide; anything wider is not one.
const MAX_COLUMNS = 256
const Column = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0), Schema.isLessThan(MAX_COLUMNS))

export const StatementFormat = Schema.Struct({
  delimiter: Delimiter,
  dateFormat: DateFormat,
  decimalSeparator: DecimalSeparator,
  hasHeader: Schema.Boolean,
  dateColumn: Column,
  descriptionColumn: Column,
  // One signed amount column, or a debit (money out) and a credit (money in)
  // column when `creditColumn` is set.
  amountColumn: Column,
  creditColumn: Schema.optional(Column),
  categoryColumn: Schema.optional(Column)
})
export type StatementFormat = typeof StatementFormat.Type

export class CsvImportError extends Schema.TaggedError<CsvImportError>()("CsvImportError", {
  line: Schema.Number,
  reason: Schema.String
}) {}

// One import is one transaction and one validate.cob run: about 0.14 ms per
// row on PostgreSQL, so 20000 rows (years of statements) store in about 3 s.
export const MAX_IMPORT_ROWS = 20000

const stripBom = (input: string): string => (input.startsWith("﻿") ? input.slice(1) : input)

// Delimited text with double-quoted fields and "" escapes.
export const parseCsv = (input: string, delimiter: Delimiter = ","): ReadonlyArray<ReadonlyArray<string>> => {
  const text = stripBom(input)
  const rows: string[][] = []
  let row: string[] = []
  let field = ""
  let inQuotes = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"'
          i++
        } else {
          inQuotes = false
        }
      } else {
        field += c
      }
    } else if (c === '"') {
      inQuotes = true
    } else if (c === delimiter) {
      row.push(field)
      field = ""
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++
      row.push(field)
      field = ""
      if (row.some((cell) => cell.trim() !== "")) rows.push(row)
      row = []
    } else {
      field += c
    }
  }
  if (field !== "" || row.length > 0) {
    row.push(field)
    if (row.some((cell) => cell.trim() !== "")) rows.push(row)
  }
  return rows
}

// ---- Cells ------------------------------------------------------------------

const DATE_PATTERNS: Record<DateFormat, RegExp> = {
  "YYYY-MM-DD": /^(\d{4})-(\d{2})-(\d{2})$/,
  "DD/MM/YYYY": /^(\d{2})[/.-](\d{2})[/.-](\d{4})$/
}

export const readDate = (cell: string, format: DateFormat): Date | undefined => {
  const match = DATE_PATTERNS[format].exec(cell.trim())
  if (match === null) return undefined
  const iso = format === "YYYY-MM-DD" ? `${match[1]}-${match[2]}-${match[3]}` : `${match[3]}-${match[2]}-${match[1]}`
  return parseIsoDay(iso)
}

// "1 234,56 €", "-1.234,56", "+12.5", "(12.50)" -> exact decimal text.
export const readAmountText = (cell: string, decimal: DecimalSeparator): string | undefined => {
  let text = cell.trim().replace(/[\s  €]/g, "").replace(/EUR$/i, "")
  if (text === "") return undefined
  let negative = false
  if (/^\(.*\)$/.test(text)) {
    negative = true
    text = text.slice(1, -1)
  }
  if (text.startsWith("-") || text.startsWith("−")) {
    negative = !negative
    text = text.slice(1)
  } else if (text.startsWith("+")) {
    text = text.slice(1)
  }
  const thousands = decimal === "," ? "." : ","
  const pattern = decimal === ","
    ? /^(\d{1,3}(\.\d{3})+|\d+)(,\d+)?$/
    : /^(\d{1,3}(,\d{3})+|\d+)(\.\d+)?$/
  if (!pattern.test(text)) return undefined
  const plain = text.split(thousands).join("").replace(decimal, ".")
  return negative ? `-${plain}` : plain
}

// ---- Detection ----------------------------------------------------------------

const countOutsideQuotes = (line: string, char: string): number => {
  let count = 0
  let inQuotes = false
  for (const c of line) {
    if (c === '"') inQuotes = !inQuotes
    else if (c === char && !inQuotes) count++
  }
  return count
}

const firstLines = (text: string, n: number): ReadonlyArray<string> =>
  stripBom(text).split(/\r?\n|\r/).filter((l) => l.trim() !== "").slice(0, n)

const detectDelimiter = (text: string): Delimiter => {
  const lines = firstLines(text, 5)
  const candidates: ReadonlyArray<Delimiter> = [";", "\t", ","]
  let best: Delimiter = ","
  let bestScore = 0
  for (const d of candidates) {
    const counts = lines.map((l) => countOutsideQuotes(l, d))
    const min = Math.min(...counts)
    // The delimiter splits every line the same way.
    if (min > 0 && counts.every((c) => c === counts[0]) && min > bestScore) {
      best = d
      bestScore = min
    }
  }
  return best
}

const normalizeHeader = (cell: string): string =>
  cell.trim().toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "")

const findHeader = (header: ReadonlyArray<string>, pattern: RegExp): number | undefined => {
  const index = header.findIndex((cell) => pattern.test(normalizeHeader(cell)))
  return index === -1 ? undefined : index
}

export class UnreadableStatement extends Schema.TaggedError<UnreadableStatement>()("UnreadableStatement", {
  reason: Schema.String
}) {}

// Guesses the format from the first rows: the separator splitting every line
// alike, the date and amount columns from their values, the others from the
// header names banks use (in French and English).
export const detectFormat = (text: string): StatementFormat | UnreadableStatement => {
  const delimiter = detectDelimiter(text)
  const rows = parseCsv(text, delimiter).slice(0, 30)
  if (rows.length === 0) return new UnreadableStatement({ reason: "the file is empty" })
  const width = Math.max(...rows.map((r) => r.length))
  if (width > MAX_COLUMNS) return new UnreadableStatement({ reason: `at most ${MAX_COLUMNS} columns` })
  const sample = rows.slice(1)
  const dateFormat: DateFormat | undefined = (["YYYY-MM-DD", "DD/MM/YYYY"] as const).find((f) =>
    sample.some((r) => r.some((c) => readDate(c, f) !== undefined))
  )
  if (dateFormat === undefined) return new UnreadableStatement({ reason: "no column holds dates" })
  const hasHeader = !rows[0]!.some((c) => readDate(c, dateFormat) !== undefined)
  const body = hasHeader ? sample : rows
  const header = hasHeader ? rows[0]! : []
  const share = (column: number, test: (cell: string) => boolean) => {
    const cells = body.map((r) => r[column] ?? "").filter((c) => c.trim() !== "")
    return cells.length === 0 ? 0 : cells.filter(test).length / cells.length
  }
  const columns = Array.from({ length: width }, (_, i) => i)
  const dateColumn = findHeader(header, /^date/) ?? columns.find((i) => share(i, (c) => readDate(c, dateFormat) !== undefined) > 0.8)
  if (dateColumn === undefined) return new UnreadableStatement({ reason: "no column holds dates" })
  const decimalSeparator: DecimalSeparator = body.some((r) => r.some((c) => /\d,\d{1,2}(\D*)$/.test(c.trim()))) ? "," : "."
  const numeric = (i: number) => i !== dateColumn && share(i, (c) => readAmountText(c, decimalSeparator) !== undefined) > 0.8
  const debit = findHeader(header, /^(debit|montant debit|sortie)/)
  const credit = findHeader(header, /^(credit|montant credit|entree)/)
  const amountByName = findHeader(header, /^(montant|amount|somme|valeur)/)
  const amountColumn = debit !== undefined && credit !== undefined
    ? debit
    : amountByName ?? columns.find((i) => numeric(i))
  if (amountColumn === undefined) return new UnreadableStatement({ reason: "no column holds amounts" })
  // Without a header, the app's own layout (date, description, amount and
  // an optional category) is read by position.
  if (!hasHeader && dateColumn === 0 && amountColumn === 2 && credit === undefined) {
    return {
      delimiter,
      dateFormat,
      decimalSeparator,
      hasHeader,
      dateColumn,
      descriptionColumn: 1,
      amountColumn,
      ...(width > 3 ? { categoryColumn: 3 } : {})
    }
  }
  const used = new Set([dateColumn, amountColumn, ...(debit !== undefined && credit !== undefined ? [credit] : [])])
  const categoryColumn = findHeader(header, /^(categor|category)/)
  if (categoryColumn !== undefined) used.add(categoryColumn)
  const longestText = columns
    .filter((i) => !used.has(i) && !numeric(i) && share(i, (c) => readDate(c, dateFormat) !== undefined) < 0.5)
    .sort((a, b) => avgLength(body, b) - avgLength(body, a))[0]
  const descriptionColumn = findHeader(header, /^(libelle|description|label|operation|intitule|details?)/) ?? longestText
  if (descriptionColumn === undefined) return new UnreadableStatement({ reason: "no column holds descriptions" })
  return {
    delimiter,
    dateFormat,
    decimalSeparator,
    hasHeader,
    dateColumn,
    descriptionColumn,
    amountColumn,
    ...(debit !== undefined && credit !== undefined ? { creditColumn: credit } : {}),
    ...(categoryColumn !== undefined ? { categoryColumn } : {})
  }
}

const avgLength = (rows: ReadonlyArray<ReadonlyArray<string>>, column: number): number =>
  rows.reduce((sum, r) => sum + (r[column]?.trim().length ?? 0), 0) / Math.max(rows.length, 1)

// ---- Reading --------------------------------------------------------------------

export interface StatementRow {
  readonly line: number
  readonly date: Date
  readonly description: string
  readonly amount: Amount.Amount
  readonly category: string | undefined
}

export interface Statement {
  // One name per column: the header cell, or "Column N" without a header.
  readonly columns: ReadonlyArray<string>
  readonly rows: ReadonlyArray<StatementRow>
}

const decodeAmount = (text: string): Amount.Amount | undefined => {
  const decoded = Schema.decodeUnknownOption(Amount.Amount)(text)
  return decoded._tag === "Some" ? decoded.value : undefined
}

// Every row is read and checked before anything is posted, so a bad line
// rejects the whole statement instead of leaving a partial import behind.
export const readStatement = (text: string, format: StatementFormat): CsvImportError | Statement => {
  const rows = parseCsv(text, format.delimiter)
  if (rows.length === 0) return new CsvImportError({ line: 0, reason: "the file is empty" })
  const header = format.hasHeader ? rows[0]! : []
  const body = format.hasHeader ? rows.slice(1) : rows
  const firstLine = format.hasHeader ? 2 : 1
  if (body.length > MAX_IMPORT_ROWS) {
    return new CsvImportError({ line: MAX_IMPORT_ROWS + firstLine, reason: `at most ${MAX_IMPORT_ROWS} rows per import: split the file` })
  }
  const width = Math.max(...rows.map((r) => r.length))
  if (width > MAX_COLUMNS) return new CsvImportError({ line: 0, reason: `at most ${MAX_COLUMNS} columns` })
  const out: StatementRow[] = []
  for (let i = 0; i < body.length; i++) {
    const line = i + firstLine
    const cells = body[i]!
    const cell = (column: number) => cells[column]?.trim() ?? ""
    const date = readDate(cell(format.dateColumn), format.dateFormat)
    if (date === undefined) {
      return new CsvImportError({ line, reason: `invalid date "${cell(format.dateColumn)}" (expected ${format.dateFormat})` })
    }
    const amount = rowAmount(cell, format)
    if (typeof amount === "string") return new CsvImportError({ line, reason: amount })
    const description = cell(format.descriptionColumn).replace(/\s+/g, " ")
    if (description === "" || description.length > MAX_LABEL_LENGTH) {
      return new CsvImportError({ line, reason: `description must be 1 to ${MAX_LABEL_LENGTH} characters` })
    }
    const category = format.categoryColumn === undefined ? "" : cell(format.categoryColumn)
    if (category.length > MAX_LABEL_LENGTH) {
      return new CsvImportError({ line, reason: `category must be at most ${MAX_LABEL_LENGTH} characters` })
    }
    out.push({ line, date, description, amount, category: category === "" ? undefined : category })
  }
  const columns = Array.from({ length: width }, (_, i) => header[i]?.trim() || `Column ${i + 1}`)
  return { columns, rows: out }
}

// The signed movement of one row, or the reason it cannot be read.
const rowAmount = (cell: (column: number) => string, format: StatementFormat): Amount.Amount | string => {
  const read = (column: number): Amount.Amount | undefined | "invalid" => {
    const raw = cell(column)
    if (raw === "") return undefined
    const text = readAmountText(raw, format.decimalSeparator)
    const amount = text === undefined ? undefined : decodeAmount(text)
    return amount ?? "invalid"
  }
  if (format.creditColumn === undefined) {
    const amount = read(format.amountColumn)
    if (amount === undefined || amount === "invalid") return `invalid amount "${cell(format.amountColumn)}"`
    return Amount.isZero(amount) ? "amount must be non-zero" : amount
  }
  // Debit and credit columns: banks write money out either positive or
  // negative in the debit column; it always leaves the account.
  const debit = read(format.amountColumn)
  const credit = read(format.creditColumn)
  if (debit === "invalid") return `invalid debit "${cell(format.amountColumn)}"`
  if (credit === "invalid") return `invalid credit "${cell(format.creditColumn)}"`
  const out = debit === undefined ? Amount.zero : Amount.negate(Amount.abs(debit))
  const amount = Amount.sum(out, credit === undefined ? Amount.zero : Amount.abs(credit))
  if (!Amount.isValidMoney(amount)) return "amount out of range"
  return Amount.isZero(amount) ? "a row needs a debit or a credit" : amount
}

// ---- Duplicates -------------------------------------------------------------------

const normalizeLabel = (description: string): string => description.trim().toLowerCase().replace(/\s+/g, " ")

// The idempotency key of each row: the same movement (account, day, amount,
// label) imported again maps to the same key, so re-importing an overlapping
// statement posts only the new rows. Identical rows of one statement are
// told apart by their rank.
export const rowKeys = (accountId: string, rows: ReadonlyArray<StatementRow>): ReadonlyArray<string> => {
  const seen = new Map<string, number>()
  return rows.map((row) => {
    const base = `${row.date.toISOString().slice(0, 10)}|${Amount.format(row.amount)}|${normalizeLabel(row.description)}`
    const rank = seen.get(base) ?? 0
    seen.set(base, rank + 1)
    return `import:${accountId}:${hashText(`${base}|${rank}`)}`
  })
}

// FNV-1a 64-bit, hex: keys stay short whatever the label length.
const utf8 = new TextEncoder()
const hashText = (text: string): string => {
  let hash = 0xcbf29ce484222325n
  for (const byte of utf8.encode(text)) {
    hash ^= BigInt(byte)
    hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn
  }
  return hash.toString(16).padStart(16, "0")
}
