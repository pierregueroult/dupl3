import { expect, test } from "bun:test"
import { Effect } from "effect"
import { Notes } from "./Notes.ts"

test("layerMemory CRUD", async () => {
  const program = Effect.gen(function*() {
    const notes = yield* Notes
    const created = yield* notes.create({ title: "a", body: "b" })
    expect((yield* notes.list).map((n) => n.id)).toEqual([created.id])
    expect((yield* notes.get(created.id)).title).toBe("a")
    yield* notes.remove(created.id)
    expect(yield* notes.list).toEqual([])
  })
  await Effect.runPromise(program.pipe(Effect.provide(Notes.layerMemory)))
})
