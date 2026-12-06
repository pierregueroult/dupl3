import * as A from "@dupl3/auth"
import { Effect, Layer, Schema } from "effect"
import { SqlClient } from "effect/sql"

type AuthService = ReturnType<typeof A.Auth.of>

const toUser = (r: any): A.User => Schema.decodeSync(A.User)({ id: r.id, email: r.email } as any)

// PostgreSQL-backed accounts and sessions.
export const makeAuthPg = Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient

  const hash = (password: string) =>
    Effect.tryPromise({
      try: () => Bun.password.hash(password, { algorithm: "argon2id" }),
      catch: () => new A.WeakPassword({ reason: "hashing failed" })
    })
  const verify = (password: string, passwordHash: string) =>
    Effect.tryPromise({
      try: () => Bun.password.verify(password, passwordHash),
      catch: () => new A.InvalidCredentials({ reason: "invalid email or password" })
    })

  const issueSession = (userId: string) =>
    Effect.gen(function*() {
      const token = crypto.randomUUID()
      const expiresAt = new Date(Date.now() + 7 * 24 * 3600 * 1000)
      yield* sql`insert into sessions ${sql.insert({ token, user_id: userId, expires_at: expiresAt.toISOString() })}`
      return token
    })

  const register = (credentials: A.Credentials) =>
    Effect.gen(function*() {
      if (credentials.password.length < 8) {
        return yield* new A.WeakPassword({ reason: "password must be at least 8 characters" })
      }
      const email = credentials.email.toLowerCase()
      const existing = yield* sql`select id from users where lower(email) = ${email}`
      if (existing.length > 0) return yield* new A.DuplicateEmail({ email })
      const passwordHash = yield* hash(credentials.password)
      const id = crypto.randomUUID()
      yield* sql.withTransaction(Effect.gen(function*() {
        yield* sql`insert into users ${sql.insert({ id, email, password_hash: passwordHash })}`
        // Every user gets exactly one workspace, seeded at registration.
        yield* sql`insert into workspaces ${sql.insert({ id, name: "Personal workspace" })}`
      }))
      const token = yield* issueSession(id)
      return { user: { id, email }, token }
    })

  const login = (credentials: A.Credentials) =>
    Effect.gen(function*() {
      const email = credentials.email.toLowerCase()
      const rows = yield* sql`select id, email, password_hash from users where lower(email) = ${email}`
      const row = (rows as any[])[0]
      if (row === undefined) return yield* new A.InvalidCredentials({ reason: "invalid email or password" })
      if (!(yield* verify(credentials.password, row.password_hash))) {
        return yield* new A.InvalidCredentials({ reason: "invalid email or password" })
      }
      const token = yield* issueSession(row.id)
      return { user: toUser(row), token }
    })

  const authenticate = (token: string) =>
    Effect.gen(function*() {
      const rows = yield* sql`select u.id, u.email, s.expires_at from sessions s join users u on u.id = s.user_id where s.token = ${token}`
      const row = (rows as any[])[0]
      if (row === undefined || new Date(row.expires_at).getTime() <= Date.now()) {
        return yield* new A.Unauthorized({ reason: "invalid or expired token" })
      }
      return toUser(row)
    })

  const logout = (token: string) => sql`delete from sessions where token = ${token}`

  const listUsers = Effect.map(
    sql`select id, email from users order by email`,
    (rows) => (rows as any[]).map(toUser)
  )

  return A.Auth.of({ register, login, authenticate, logout, listUsers } as any)
})

export const authLayerPg = Layer.effect(A.Auth, makeAuthPg)
