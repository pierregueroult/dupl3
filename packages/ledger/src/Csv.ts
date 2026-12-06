import { Schema } from "effect"

// Minimal CSV parser: comma-separated, double-quoted fields with "" escapes.
export const parseCsv = (text: string): ReadonlyArray<ReadonlyArray<string>> => {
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
