import type { Effect } from "effect"
import type { User } from "./Auth.ts"

export interface StoredUser extends User {
  readonly passwordHash: string
}

export interface StoredSession {
  // SHA-256 of the bearer token: a leaked table does not leak live sessions.
  readonly tokenHash: string
  readonly userId: string
  readonly expiresAt: Date
}

// Storage of accounts and sessions. It holds no rule (`Auth.make` hashes,
// validates and expires); infrastructure failures are defects.
export interface AuthRepository {
  // Emails are stored and compared lower-cased.
  readonly findUserByEmail: (email: string) => Effect.Effect<StoredUser | undefined>
  // Stores the user and seeds their workspace, atomically. Returns false,
  // storing nothing, when the email is already taken.
  readonly insertUser: (user: StoredUser) => Effect.Effect<boolean>
  readonly insertSession: (session: StoredSession) => Effect.Effect<void>
  // The user of an unexpired session.
  readonly findSessionUser: (tokenHash: string, now: Date) => Effect.Effect<User | undefined>
  readonly deleteSession: (tokenHash: string) => Effect.Effect<void>
  readonly deleteExpiredSessions: (now: Date) => Effect.Effect<void>
  readonly listUsers: Effect.Effect<ReadonlyArray<User>>
}
