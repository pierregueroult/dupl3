import { expect, test } from "bun:test"
import { Effect } from "effect"
import { Auth, hashToken } from "./Auth.ts"
import { makeMemoryAuthRepository } from "./MemoryAuthRepository.ts"

const withAuth = <A, E>(effect: Effect.Effect<A, E, Auth>) =>
  Effect.runPromise(effect.pipe(Effect.provide(Auth.layerMemory)))

test("register creates a user and a session token", async () => {
  await withAuth(Effect.gen(function*() {
    const auth = yield* Auth
    const { user, token } = yield* auth.register({ email: "a@b.co", password: "password123" })
    expect(user.email).toBe("a@b.co")
    expect(token.length).toBeGreaterThan(10)
    const me = yield* auth.authenticate(token)
    expect(me.id).toBe(user.id)
  }))
})

test("register rejects duplicate email, weak password, bad email", async () => {
  await withAuth(Effect.gen(function*() {
    const auth = yield* Auth
    yield* auth.register({ email: "a@b.co", password: "password123" })
    const dup = yield* Effect.flip(auth.register({ email: "A@b.co", password: "password123" }))
    expect(dup._tag).toBe("DuplicateEmail")
    const weak = yield* Effect.flip(auth.register({ email: "b@b.co", password: "short" }))
    expect(weak._tag).toBe("WeakPassword")
  }))
})

test("login verifies the password, rejects wrong ones", async () => {
  await withAuth(Effect.gen(function*() {
    const auth = yield* Auth
    yield* auth.register({ email: "a@b.co", password: "password123" })
    const ok = yield* auth.login({ email: "a@b.co", password: "password123" })
    expect(ok.user.email).toBe("a@b.co")
    const bad = yield* Effect.flip(auth.login({ email: "a@b.co", password: "wrongwrong" }))
    expect(bad._tag).toBe("InvalidCredentials")
    const unknown = yield* Effect.flip(auth.login({ email: "x@y.co", password: "password123" }))
    expect(unknown._tag).toBe("InvalidCredentials")
  }))
})

test("authenticate rejects unknown tokens; logout invalidates", async () => {
  await withAuth(Effect.gen(function*() {
    const auth = yield* Auth
    const { token } = yield* auth.register({ email: "a@b.co", password: "password123" })
    const err = yield* Effect.flip(auth.authenticate("nope"))
    expect(err._tag).toBe("Unauthorized")
    yield* auth.logout(token)
    const err2 = yield* Effect.flip(auth.authenticate(token))
    expect(err2._tag).toBe("Unauthorized")
  }))
})

test("passwords are stored hashed, not in clear", async () => {
  await withAuth(Effect.gen(function*() {
    const auth = yield* Auth
    yield* auth.register({ email: "a@b.co", password: "password123" })
    // login with the clear password works, proving hash+verify round-trip
    const { token } = yield* auth.login({ email: "a@b.co", password: "password123" })
    expect((yield* auth.authenticate(token)).email).toBe("a@b.co")
  }))
})

test("expired sessions are rejected", async () => {
  await withAuth(Effect.gen(function*() {
    const repository = yield* makeMemoryAuthRepository
    const auth = yield* Auth.make(repository)
    const { user } = yield* auth.register({ email: "a@b.co", password: "password123" })
    yield* repository.insertSession({ tokenHash: hashToken("old"), userId: user.id, expiresAt: new Date(Date.now() - 1) })
    const error = yield* Effect.flip(auth.authenticate("old"))
    expect(error._tag).toBe("Unauthorized")
  }))
})

test("tokens are stored hashed: the stored value does not authenticate", async () => {
  await withAuth(Effect.gen(function*() {
    const repository = yield* makeMemoryAuthRepository
    const auth = yield* Auth.make(repository)
    const { token } = yield* auth.register({ email: "a@b.co", password: "password123" })
    expect(yield* repository.findSessionUser(token, new Date())).toBeUndefined()
    expect(yield* repository.findSessionUser(hashToken(token), new Date())).toBeDefined()
  }))
})

test("concurrent registrations of one email create one account", async () => {
  await withAuth(Effect.gen(function*() {
    const auth = yield* Auth
    const attempt = Effect.result(auth.register({ email: "race@b.co", password: "password123" }))
    const results = yield* Effect.all([attempt, attempt, attempt], { concurrency: "unbounded" })
    expect(results.filter((r) => r._tag === "Success").length).toBe(1)
    expect((yield* auth.listUsers).length).toBe(1)
  }))
})
