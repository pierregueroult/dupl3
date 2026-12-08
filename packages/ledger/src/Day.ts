import { Schema, SchemaTransformation } from "effect"

const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/

// Strict calendar day (YYYY-MM-DD, UTC). `new Date()` would silently roll
// "2026-02-31" over to March 3 and read "03/04/2026" in the server's time zone.
export const parseIsoDay = (value: string): Date | undefined => {
  const match = ISO_DAY.exec(value)
  if (match === null) return undefined
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])]
  const date = new Date(Date.UTC(year, month - 1, day))
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
    ? date
    : undefined
}

export const formatIsoDay = (date: Date): string => date.toISOString().slice(0, 10)

// A day as text: what query parameters and client payloads carry.
export const IsoDay = Schema.String.check(
  Schema.makeFilter((s) => parseIsoDay(s) !== undefined, { expected: "a calendar day YYYY-MM-DD", description: "a calendar day YYYY-MM-DD" })
)

// A day decoded to a UTC midnight Date, for user-submitted dates.
export const CalendarDay = IsoDay.pipe(Schema.decodeTo(
  Schema.Date,
  SchemaTransformation.transform({
    decode: (value: string) => parseIsoDay(value) ?? new Date(Number.NaN),
    encode: formatIsoDay
  })
))
