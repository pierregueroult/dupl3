import { expect, test } from "bun:test"
import { CsvImportError, MAX_IMPORT_ROWS, parseImportEntries } from "./Csv.ts"

const statement = (rows: number) =>
  "date,description,amount\n" + Array.from({ length: rows }, (_, i) => `2026-11-03,Row ${i},-1.5`).join("\n")

test("an import is bounded in rows, so one request cannot hold the server", () => {
  const atLimit = parseImportEntries(statement(MAX_IMPORT_ROWS))
  expect(atLimit instanceof CsvImportError).toBe(false)
  const over = parseImportEntries(statement(MAX_IMPORT_ROWS + 1))
  expect(over instanceof CsvImportError && over.line).toBe(MAX_IMPORT_ROWS + 2)
})
