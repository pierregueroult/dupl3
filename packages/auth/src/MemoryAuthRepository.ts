import { Effect, Ref } from "effect"
import type { AuthRepository, StoredSession, StoredUser } from "./AuthRepository.ts"

// In-memory accounts and sessions (dev and tests).
export const makeMemoryAuthRepository: Effect.Effect<AuthRepository> = Effect.gen(function*() {
  const users = yield* Ref.make(new Map<string, StoredUser>())
  const sessions = yield* Ref.make(new Map<string, StoredSession>())
  const toUser = (u: StoredUser) => ({ id: u.id, email: u.email })

  return {
    findUserByEmail: (email) => Effect.map(Ref.get(users), (map) => map.get(email)),
    insertUser: (user) =>
      Ref.modify(users, (map) => (map.has(user.email) ? [false, map] : [true, new Map(map).set(user.email, user)])),
    insertSession: (session) => Ref.update(sessions, (map) => new Map(map).set(session.tokenHash, session)),
    findSessionUser: (tokenHash, now) =>
      Effect.gen(function*() {
        const session = (yield* Ref.get(sessions)).get(tokenHash)
        if (session === undefined || session.expiresAt.getTime() <= now.getTime()) return undefined
        const user = [...(yield* Ref.get(users)).values()].find((u) => u.id === session.userId)
        return user === undefined ? undefined : toUser(user)
      }),
    deleteSession: (tokenHash) =>
      Ref.update(sessions, (map) => {
        const next = new Map(map)
        next.delete(tokenHash)
        return next
      }),
    deleteExpiredSessions: (now) =>
      Ref.update(sessions, (map) => new Map([...map].filter(([, s]) => s.expiresAt.getTime() > now.getTime()))),
    listUsers: Effect.map(Ref.get(users), (map) => [...map.values()].map(toUser))
  }
})
