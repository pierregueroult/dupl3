// "1 transaction", "3 transactions": English nouns with a regular plural.
export const counted = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? "" : "s"}`
