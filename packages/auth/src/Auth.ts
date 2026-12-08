import { Context, Effect, Layer, Schema } from "effect"
import type { AuthRepository } from "./AuthRepository.ts"
import { makeMemoryAuthRepository } from "./MemoryAuthRepository.ts"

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

export const MIN_PASSWORD_LENGTH = 8
// Hashing cost grows with the input: an unbounded password is a cheap way to
// burn the server's CPU.
export const MAX_PASSWORD_LENGTH = 256

export const Credentials = Schema.Struct({
  email: Schema.String.check(Schema.isMaxLength(254), Schema.isPattern(/^[^@\s]+@[^@\s]+\.[^@\s]+$/)),
  password: Schema.String.check(Schema.isMaxLength(MAX_PASSWORD_LENGTH))
})
export type Credentials = typeof Credentials.Type

export const SESSION_TTL_MS = 7 * 24 * 3600 * 1000

const INVALID_CREDENTIALS = "invalid email or password"

// 256 random bits, URL-safe.
const newToken = (): string => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url")

export const hashToken = (token: string): string => new Bun.CryptoHasher("sha256").update(token).digest("hex")

// Accounts and sessions: argon2id password hashes (Bun.password), random
// bearer tokens stored hashed, sessions expiring after SESSION_TTL_MS.
export class Auth extends Context.Service<Auth, {
  readonly register: (credentials: Credentials) => Effect.Effect<{ user: User; token: string }, DuplicateEmail | WeakPassword>
  readonly login: (credentials: Credentials) => Effect.Effect<{ user: User; token: string }, InvalidCredentials>
  readonly authenticate: (token: string) => Effect.Effect<User, Unauthorized>
  readonly logout: (token: string) => Effect.Effect<void>
  readonly listUsers: Effect.Effect<ReadonlyArray<User>>
}>()("dupl3/Auth") {
  static readonly make = (repository: AuthRepository) =>
    Effect.gen(function*() {
      const hashPassword = (password: string) => Effect.promise(() => Bun.password.hash(password, { algorithm: "argon2id" }))
      const verifyPassword = (password: string, passwordHash: string) =>
        Effect.promise(() => Bun.password.verify(password, passwordHash))
      // Verified against when the email is unknown, so that a login answers
      // in the same time whether the account exists or not.
      const decoyHash = yield* hashPassword(newToken())

      const openSession = (user: User) =>
        Effect.gen(function*() {
          const token = newToken()
          const now = new Date()
          yield* repository.deleteExpiredSessions(now)
          yield* repository.insertSession({
            tokenHash: hashToken(token),
            userId: user.id,
            expiresAt: new Date(now.getTime() + SESSION_TTL_MS)
          })
          return { user, token }
        })

      const register = (credentials: Credentials) =>
        Effect.gen(function*() {
          if (credentials.password.length < MIN_PASSWORD_LENGTH) {
            return yield* new WeakPassword({ reason: `password must be at least ${MIN_PASSWORD_LENGTH} characters` })
          }
          const email = credentials.email.toLowerCase()
          const passwordHash = yield* hashPassword(credentials.password)
          const user: User = { id: crypto.randomUUID(), email }
          const inserted = yield* repository.insertUser({ ...user, passwordHash })
          if (!inserted) return yield* new DuplicateEmail({ email })
          return yield* openSession(user)
        })

      const login = (credentials: Credentials) =>
        Effect.gen(function*() {
          const stored = yield* repository.findUserByEmail(credentials.email.toLowerCase())
          const valid = yield* verifyPassword(credentials.password, stored?.passwordHash ?? decoyHash)
          if (stored === undefined || !valid) return yield* new InvalidCredentials({ reason: INVALID_CREDENTIALS })
          return yield* openSession({ id: stored.id, email: stored.email })
        })

      const authenticate = (token: string) =>
        Effect.flatMap(
          repository.findSessionUser(hashToken(token), new Date()),
          (user) => user !== undefined ? Effect.succeed(user) : Effect.fail(new Unauthorized({ reason: "invalid or expired token" }))
        )

      return Auth.of({
        register,
        login,
        authenticate,
        logout: (token) => repository.deleteSession(hashToken(token)),
        listUsers: repository.listUsers
      })
    })

  static readonly layerMemory = Layer.effect(Auth, Effect.flatMap(makeMemoryAuthRepository, Auth.make))
}
