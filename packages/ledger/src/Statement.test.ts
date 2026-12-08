import { expect, test } from "bun:test"
import * as Amount from "./Amount.ts"
import {
  CsvImportError,
  MAX_IMPORT_ROWS,
  type StatementFormat,
  UnreadableStatement,
  detectFormat,
  readAmountText,
  readStatement,
  rowKeys
} from "./Statement.ts"

const read = (text: string) => {
  const format = detectFormat(text)
  if (format instanceof UnreadableStatement) throw new Error(format.reason)
  const statement = readStatement(text, format)
  if (statement instanceof CsvImportError) throw new Error(`line ${statement.line}: ${statement.reason}`)
  return { format, rows: statement.rows.map((r) => [r.date.toISOString().slice(0, 10), r.description, Amount.format(r.amount), r.category]) }
}

test("the app's own format still reads", () => {
  const { format, rows } = read("date,description,amount,category\n2026-11-03,Marché,-42.10,Courses\n2026-11-04,Paie,2500,")
  expect(format).toMatchObject({ delimiter: ",", dateFormat: "YYYY-MM-DD", decimalSeparator: ".", hasHeader: true, categoryColumn: 3 })
  expect(rows).toEqual([["2026-11-03", "Marché", "-42.1", "Courses"], ["2026-11-04", "Paie", "2500", undefined]])
})

test("a French bank export: semicolons, day-first dates, decimal comma, debit and credit columns", () => {
  const csv = [
    "﻿Date;Libellé;Débit;Crédit",
    "03/11/2026;CB CARREFOUR MARNEGRISE;-1 234,56;",
    "04/11/2026;VIR SALAIRE HOTEL VAULNAIRE;;2 500,00",
    '05/11/2026;"PRLV ""BOX"" INTERNET";39,99;'
  ].join("\r\n")
  const { format, rows } = read(csv)
  expect(format).toMatchObject({ delimiter: ";", dateFormat: "DD/MM/YYYY", decimalSeparator: ",", dateColumn: 0, descriptionColumn: 1, amountColumn: 2, creditColumn: 3 })
  expect(rows).toEqual([
    ["2026-11-03", "CB CARREFOUR MARNEGRISE", "-1234.56", undefined],
    ["2026-11-04", "VIR SALAIRE HOTEL VAULNAIRE", "2500", undefined],
    ["2026-11-05", 'PRLV "BOX" INTERNET', "-39.99", undefined]
  ])
})

test("a single signed amount column with a header in another order", () => {
  const { format, rows } = read("Libellé;Date opération;Montant\nLoyer;05/11/2026;-1.150,00\nRemboursement;06/11/2026;+20,5")
  expect(format).toMatchObject({ dateColumn: 1, descriptionColumn: 0, amountColumn: 2 })
  expect(rows.map((r) => r[2])).toEqual(["-1150", "20.5"])
})

test("amount cells: separators, signs and currency", () => {
  expect(readAmountText("1 234,56 €", ",")).toBe("1234.56")
  expect(readAmountText("−12,30", ",")).toBe("-12.30")
  expect(readAmountText("(12.50)", ".")).toBe("-12.50")
  expect(readAmountText("1,234.5", ".")).toBe("1234.5")
  expect(readAmountText("12.345,6", ",")).toBe("12345.6")
  expect(readAmountText("12,3,4", ",")).toBeUndefined()
  expect(readAmountText("abc", ".")).toBeUndefined()
})

test("a bad row rejects the statement with its line", () => {
  const format: StatementFormat = {
    delimiter: ",", dateFormat: "YYYY-MM-DD", decimalSeparator: ".", hasHeader: true,
    dateColumn: 0, descriptionColumn: 1, amountColumn: 2
  }
  const date = readStatement("date,description,amount\n2026-11-03,a,-1\n2026-02-30,b,-1", format)
  expect(date instanceof CsvImportError && [date.line, date.reason]).toEqual([3, 'invalid date "2026-02-30" (expected YYYY-MM-DD)'])
  const zero = readStatement("date,description,amount\n2026-11-03,a,0", format)
  expect(zero instanceof CsvImportError && zero.reason).toBe("amount must be non-zero")
  const precision = readStatement("date,description,amount\n2026-11-03,a,1.23456", format)
  expect(precision instanceof CsvImportError && precision.reason).toBe('invalid amount "1.23456"')
})

test("an import is bounded in rows, so one request cannot hold the server", () => {
  const statement = (n: number) =>
    "date,description,amount\n" + Array.from({ length: n }, (_, i) => `2026-11-03,Row ${i},-1.5`).join("\n")
  const format = detectFormat(statement(3)) as StatementFormat
  expect(readStatement(statement(MAX_IMPORT_ROWS), format) instanceof CsvImportError).toBe(false)
  const over = readStatement(statement(MAX_IMPORT_ROWS + 1), format)
  expect(over instanceof CsvImportError && over.line).toBe(MAX_IMPORT_ROWS + 2)
})

test("row keys: the same movement maps to the same key, identical rows are told apart", () => {
  const rows = read("date,description,amount\n2026-11-03,Café,-2.5\n2026-11-03,Café,-2.5\n2026-11-04,Café,-2.5").rows
  const statement = readStatement(
    "date,description,amount\n2026-11-03,Café,-2.5\n2026-11-03,Café,-2.5\n2026-11-04,Café,-2.5",
    detectFormat("date,description,amount\n2026-11-03,Café,-2.5") as StatementFormat
  ) as Exclude<ReturnType<typeof readStatement>, CsvImportError>
  const keys = rowKeys("acc", statement.rows)
  expect(rows.length).toBe(3)
  expect(new Set(keys).size).toBe(3)
  // The overlapping part of a later statement gets the same keys.
  const later = readStatement(
    "date,description,amount\n2026-11-03,café ,-2.50\n2026-11-03,Café,-2.5\n2026-11-05,Pain,-1",
    detectFormat("date,description,amount\n2026-11-03,Café,-2.5") as StatementFormat
  ) as Exclude<ReturnType<typeof readStatement>, CsvImportError>
  expect(rowKeys("acc", later.rows).slice(0, 2)).toEqual(keys.slice(0, 2))
  expect(rowKeys("other", statement.rows)[0]).not.toBe(keys[0])
})

test("a file without dates is refused with a reason", () => {
  const result = detectFormat("a,b\nc,d")
  expect(result instanceof UnreadableStatement && result.reason).toBe("no column holds dates")
})

test("without a header, the app's own layout is read by position", () => {
  const { format, rows } = read("2026-12-01,a,-9,Small\n2026-12-01,b,-10,Big")
  expect(format).toMatchObject({ hasHeader: false, descriptionColumn: 1, amountColumn: 2, categoryColumn: 3 })
  expect(rows[0]).toEqual(["2026-12-01", "a", "-9", "Small"])
})

test("a file wider than any statement is refused", () => {
  const wide = `${"x,".repeat(300)}2026-12-01,-9`
  const detected = detectFormat(wide)
  expect(detected instanceof UnreadableStatement && detected.reason).toBe("at most 256 columns")
  const format: StatementFormat = {
    delimiter: ",", dateFormat: "YYYY-MM-DD", decimalSeparator: ".", hasHeader: false,
    dateColumn: 0, descriptionColumn: 1, amountColumn: 2
  }
  const read = readStatement(`2026-12-01,a,-9\n${wide}`, format)
  expect(read instanceof CsvImportError && read.reason).toBe("at most 256 columns")
})
