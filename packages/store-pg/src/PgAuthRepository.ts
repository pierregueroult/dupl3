import * as A from "@dupl3/auth"
import * as L from "@dupl3/ledger"
import { Effect, Layer } from "effect"
import { SqlClient, SqlError } from "effect/sql"

interface UserRow {
  readonly id: string
  readonly email: string
}
interface StoredUserRow extends UserRow {
  readonly password_hash: string
}

const orDefect = <A_, E, R>(effect: Effect.Effect<A_, E, R>): Effect.Effect<A_, never, R> =>
  Effect.catch(effect, (error) =>
    Effect.die(new L.StoreError({ reason: SqlError.isSqlError(error) ? error.message : String(error) })))

// PostgreSQL accounts and sessions.
export const makePgAuthRepository: Effect.Effect<A.AuthRepository, never, SqlClient.SqlClient> = Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  const toUser = (r: UserRow): A.User => ({ id: r.id, email: r.email })

  return {
    findUserByEmail: (email) =>
      orDefect(Effect.map(
        sql<StoredUserRow>`select id, email, password_hash from users where email = ${email}`,
        (rows) => rows[0] === undefined ? undefined : { ...toUser(rows[0]), passwordHash: rows[0].password_hash }
      )),
    // The unique index on users(email) decides concurrent registrations.
    insertUser: (user) =>
      orDefect(sql.withTransaction(Effect.gen(function*() {
        const inserted = yield* sql<UserRow>`insert into users ${sql.insert({ id: user.id, email: user.email, password_hash: user.passwordHash })}
          on conflict do nothing returning id, email`
        if (inserted.length === 0) return false
        // Every user gets exactly one workspace, seeded at registration.
        yield* sql`insert into workspaces ${sql.insert({ id: user.id, name: "Personal workspace" })}`
        return true
      }))),
    insertSession: (session) =>
      orDefect(sql`insert into auth_sessions ${sql.insert({
        token_hash: session.tokenHash,
        user_id: session.userId,
        expires_at: session.expiresAt.toISOString()
      })}`),
    findSessionUser: (tokenHash, now) =>
      orDefect(Effect.map(
        sql<UserRow>`select u.id, u.email from auth_sessions s join users u on u.id = s.user_id
          where s.token_hash = ${tokenHash} and s.expires_at > ${now.toISOString()}`,
        (rows) => rows[0] === undefined ? undefined : toUser(rows[0])
      )),
    deleteSession: (tokenHash) => orDefect(Effect.asVoid(sql`delete from auth_sessions where token_hash = ${tokenHash}`)),
    deleteExpiredSessions: (now) =>
      orDefect(Effect.asVoid(sql`delete from auth_sessions where expires_at <= ${now.toISOString()}`)),
    listUsers: orDefect(Effect.map(sql<UserRow>`select id, email from users order by email`, (rows) => rows.map(toUser)))
  }
})

export const authLayerPg = Layer.effect(A.Auth, Effect.flatMap(makePgAuthRepository, A.Auth.make))
