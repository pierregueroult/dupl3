import { Context, Effect, Layer, Ref, Schema } from "effect"

export const User = Schema.Struct({
  id: Schema.String,
  email: Schema.String
})
export type User = typeof User.Type

export class DuplicateEmail extends Schema.TaggedError<DuplicateEmail>()("DuplicateEmail", {
  email: Schema.String
}) {}

export class WeakPassword extends Schema.TaggedError<WeakPassword>()("WeakPassword", {
  reason: Schema.String
}) {}

export class InvalidCredentials extends Schema.TaggedError<InvalidCredentials>()("InvalidCredentials", {
  reason: Schema.String
}) {}

export class Unauthorized extends Schema.TaggedError<Unauthorized>()("Unauthorized", {
  reason: Schema.String
}) {}

export const Credentials = Schema.Struct({
  email: Schema.String.check(Schema.isPattern(/^[^@\s]+@[^@\s]+\.[^@\s]+$/)),
  password: Schema.String
})
export type Credentials = typeof Credentials.Type

const SESSION_TTL_MS = 7 * 24 * 3600 * 1000

interface Session {
  readonly token: string
  readonly userId: string
  readonly expiresAt: number
}

// Accounts and sessions. In-memory implementation; PostgreSQL becomes the
// authoritative store behind this same interface. Passwords are hashed with
// argon2id (Bun.password); tokens are random and expire.
export class Auth extends Context.Service<Auth, {
  readonly register: (
    credentials: Credentials
  ) => Effect.Effect<{ user: User; token: string }, DuplicateEmail | WeakPassword>
  readonly login: (
    credentials: Credentials
  ) => Effect.Effect<{ user: User; token: string }, InvalidCredentials>
  readonly authenticate: (token: string) => Effect.Effect<User, Unauthorized>
  readonly logout: (token: string) => Effect.Effect<void>
  readonly listUsers: Effect.Effect<ReadonlyArray<User>>
}>()("dupl3/Auth") {
  static readonly layerMemory = Layer.effect(
    Auth,
    Effect.gen(function*() {
      const usersByEmail = yield* Ref.make(new Map<string, User & { passwordHash: string }>())
      const sessions = yield* Ref.make(new Map<string, Session>())

      const hash = (password: string) =>
        Effect.tryPromise({
          try: () => Bun.password.hash(password, { algorithm: "argon2id" }),
          catch: () => new WeakPassword({ reason: "hashing failed" })
        })

      const verify = (password: string, passwordHash: string) =>
        Effect.tryPromise({
          try: () => Bun.password.verify(password, passwordHash),
          catch: () => new InvalidCredentials({ reason: "invalid email or password" })
        })

      const issueSession = (userId: string): Effect.Effect<string> =>
        Effect.gen(function*() {
          const token = crypto.randomUUID()
          yield* Ref.update(sessions, (map) =>
            new Map(map).set(token, { token, userId, expiresAt: Date.now() + SESSION_TTL_MS })
          )
          return token
        })

      const register = (credentials: Credentials) =>
        Effect.gen(function*() {
          if (credentials.password.length < 8) {
            return yield* new WeakPassword({ reason: "password must be at least 8 characters" })
          }
          const email = credentials.email.toLowerCase()
          const existing = yield* Ref.get(usersByEmail)
          if (existing.has(email)) {
            return yield* new DuplicateEmail({ email })
          }
          const passwordHash = yield* hash(credentials.password)
          const user = { id: crypto.randomUUID(), email, passwordHash }
          yield* Ref.update(usersByEmail, (map) => new Map(map).set(email, user))
          const token = yield* issueSession(user.id)
          return { user: { id: user.id, email: user.email }, token }
        })

      const login = (credentials: Credentials) =>
        Effect.gen(function*() {
          const email = credentials.email.toLowerCase()
          const user = (yield* Ref.get(usersByEmail)).get(email)
          if (user === undefined) {
            return yield* new InvalidCredentials({ reason: "invalid email or password" })
          }
          if (!(yield* verify(credentials.password, user.passwordHash))) {
            return yield* new InvalidCredentials({ reason: "invalid email or password" })
          }
          const token = yield* issueSession(user.id)
          return { user: { id: user.id, email: user.email }, token }
        })

      const authenticate = (token: string) =>
        Effect.gen(function*() {
          const session = (yield* Ref.get(sessions)).get(token)
          if (session === undefined || session.expiresAt <= Date.now()) {
            return yield* new Unauthorized({ reason: "invalid or expired token" })
          }
          const all = yield* Ref.get(usersByEmail)
          const user = [...all.values()].find((u) => u.id === session.userId)
          if (user === undefined) {
            return yield* new Unauthorized({ reason: "unknown user" })
          }
          return { id: user.id, email: user.email }
        })

      const logout = (token: string) =>
        Ref.update(sessions, (map) => {
          const next = new Map(map)
          next.delete(token)
          return next
        })

      const listUsers = Effect.map(Ref.get(usersByEmail), (map) =>
        [...map.values()].map((u) => ({ id: u.id, email: u.email }))
      )

      return Auth.of({ register, login, authenticate, logout, listUsers })
    })
  )
}
