import { Schema } from "effect"
import * as Amount from "./Amount.ts"
import { parseIsoDay } from "./Day.ts"
import { MAX_LABEL_LENGTH } from "./Label.ts"

// Minimal CSV parser: comma-separated, double-quoted fields with "" escapes.
export const parseCsv = (input: string): ReadonlyArray<ReadonlyArray<string>> => {
  // Bank exports often start with a UTF-8 byte order mark.
  const text = input.startsWith("\uFEFF") ? input.slice(1) : input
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
    } else if (c === ",") {
      row.push(field)
      field = ""
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++
      row.push(field)
      field = ""
      if (row.length > 1 || row[0] !== "") rows.push(row)
      row = []
    } else {
      field += c
    }
  }
  if (field !== "" || row.length > 0) {
    row.push(field)
    rows.push(row)
  }
  return rows
}

export interface CsvImportRow {
  readonly line: number
  readonly date: string
  readonly description: string
  readonly amount: string
  readonly category?: string | undefined
}

export class CsvImportError extends Schema.TaggedError<CsvImportError>()("CsvImportError", {
  line: Schema.Number,
  reason: Schema.String
}) {}

// Bank statement rows: date,description,amount[,category]
export const parseImportRows = (csv: string): CsvImportError | ReadonlyArray<CsvImportRow> => {
  const rows = parseCsv(csv)
  if (rows.length === 0) return new CsvImportError({ line: 0, reason: "empty file" })
  const first = rows[0]!
  const hasHeader = first[0]!.trim().toLowerCase() === "date"
  const body = hasHeader ? rows.slice(1) : rows
  const out: CsvImportRow[] = []
  for (let i = 0; i < body.length; i++) {
    const line = i + (hasHeader ? 2 : 1)
    const cells = body[i]!
    const [date, description, amount, category] = cells
    if (date === undefined || description === undefined || amount === undefined || amount.trim() === "") {
      return new CsvImportError({ line, reason: "expected date,description,amount[,category]" })
    }
    out.push({
      line,
      date: date.trim(),
      description: description.trim(),
      amount: amount.trim(),
      category: category !== undefined && category.trim() !== "" ? category.trim() : undefined
    })
  }
  return out
}

export interface ImportEntry {
  readonly line: number
  readonly date: Date
  readonly description: string
  readonly amount: Amount.Amount
  readonly category: string
}


// One import is one transaction and one validate.cob run: about 0.14 ms per
// row on PostgreSQL, so 20000 rows (years of statements) store in about 3 s.
export const MAX_IMPORT_ROWS = 20000

// Parses and validates every row before anything is posted, so a bad line
// rejects the whole file instead of leaving a partial import behind.
export const parseImportEntries = (csv: string): CsvImportError | ReadonlyArray<ImportEntry> => {
  const rows = parseImportRows(csv)
  if (rows instanceof CsvImportError) return rows
  if (rows.length > MAX_IMPORT_ROWS) {
    return new CsvImportError({
      line: rows[MAX_IMPORT_ROWS]!.line,
      reason: `at most ${MAX_IMPORT_ROWS} rows per import: split the file`
    })
  }
  const out: ImportEntry[] = []
  for (const row of rows) {
    const date = parseIsoDay(row.date)
    if (date === undefined) {
      return new CsvImportError({ line: row.line, reason: `invalid date "${row.date}" (expected YYYY-MM-DD)` })
    }
    const amount = Schema.decodeUnknownOption(Amount.Amount)(row.amount)
    if (amount._tag === "None") {
      return new CsvImportError({ line: row.line, reason: `invalid amount "${row.amount}"` })
    }
    if (Amount.isZero(amount.value)) {
      return new CsvImportError({ line: row.line, reason: "amount must be non-zero" })
    }
    if (row.description === "" || row.description.length > MAX_LABEL_LENGTH) {
      return new CsvImportError({ line: row.line, reason: `description must be 1 to ${MAX_LABEL_LENGTH} characters` })
    }
    const category = row.category ?? "Uncategorized"
    if (category.length > MAX_LABEL_LENGTH) {
      return new CsvImportError({ line: row.line, reason: `category must be at most ${MAX_LABEL_LENGTH} characters` })
    }
    out.push({ line: row.line, date, description: row.description, amount: amount.value, category })
  }
  return out
}
