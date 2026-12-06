import { PgClient } from "@effect/sql-pg"
import { Effect, Layer } from "effect"
import { SqlClient } from "effect/sql"

// PostgreSQL is the authoritative store for financial records and accounts
// (infos.md). Amounts are stored as `numeric` — exact decimals, never floats.
export const PgLive = PgClient.layer({
  host: process.env.PGHOST ?? "/tmp",
  port: Number(process.env.PGPORT ?? 5433),
  username: process.env.PGUSER ?? "postgres",
  database: process.env.PGDATABASE ?? "dupl3"
})

const statements = [
  `create table if not exists users (
    id text primary key,
    email text not null unique,
    password_hash text not null,
    created_at timestamptz not null default now()
  )`,
  `create table if not exists sessions (
    token text primary key,
    user_id text not null references users(id) on delete cascade,
    expires_at timestamptz not null
  )`,
  `create table if not exists accounts (
    id text primary key,
    user_id text not null,
    name text not null,
    type text not null,
    currency text not null
  )`,
  `create table if not exists categories (
    id text primary key,
    user_id text not null,
    name text not null,
    account_id text not null references accounts(id) on delete cascade
  )`,
  `create table if not exists entries (
    id text primary key,
    user_id text not null,
    date timestamptz not null,
    description text not null,
    category_id text,
    reverses text
  )`,
  `create table if not exists postings (
    entry_id text not null references entries(id) on delete cascade,
    account_id text not null references accounts(id) on delete cascade,
    amount numeric not null,
    primary key (entry_id, account_id)
  )`,
  `create table if not exists reconciled_entries (
    entry_id text primary key references entries(id) on delete cascade,
    user_id text not null
  )`,
  `create table if not exists budgets (
    id text primary key,
    user_id text not null,
    category_id text not null,
    amount numeric not null,
    unique (user_id, category_id)
  )`,
  `create table if not exists recurring_payments (
    id text primary key,
    user_id text not null,
    description text not null,
    amount numeric not null,
    account_id text not null references accounts(id),
    category_id text not null references categories(id),
    day_of_month int not null,
    next_date timestamptz not null
  )`,
  `create table if not exists loans (
    id text primary key,
    user_id text not null,
    name text not null,
    asset_account_id text not null references accounts(id),
    liability_account_id text not null references accounts(id),
    interest_account_id text not null references accounts(id),
    principal numeric not null,
    annual_rate numeric not null,
    months int not null,
    start_date timestamptz not null,
    paid_months int not null default 0
  )`,
  `create table if not exists loan_schedule (
    loan_id text not null references loans(id) on delete cascade,
    month int not null,
    payment numeric not null,
    interest numeric not null,
    capital numeric not null,
    balance numeric not null,
    primary key (loan_id, month)
  )`
]

export const migrations = Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  for (const statement of statements) {
    yield* sql.unsafe(statement)
  }
})

export { PgLive as layer }
