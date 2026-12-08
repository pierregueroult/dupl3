import { PgClient } from "@effect/sql-pg"
import { Effect } from "effect"
import { SqlClient } from "effect/sql"

// PostgreSQL is the authoritative store for financial records and accounts
// (infos.md). Amounts are stored as `numeric` - exact decimals, never floats.
export const pgLayer = (database: string) =>
  PgClient.layer({
    host: process.env.PGHOST ?? "/tmp",
    port: Number(process.env.PGPORT ?? 5433),
    username: process.env.PGUSER ?? "postgres",
    database
  })

export const PgLive = pgLayer(process.env.PGDATABASE ?? "dupl3")

const statements = [
  `create table if not exists users (
    id text primary key,
    email text not null unique,
    password_hash text not null,
    created_at timestamptz not null default now()
  )`,
  // Sessions are keyed by the SHA-256 of their bearer token. The former
  // `sessions` table kept tokens in clear: it is dropped (users log in again).
  `drop table if exists sessions`,
  `create table if not exists auth_sessions (
    token_hash text primary key,
    user_id text not null references users(id) on delete cascade,
    expires_at timestamptz not null
  )`,
  `create index if not exists auth_sessions_expiry on auth_sessions (expires_at)`,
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
  // One rule per pattern, compared by its match key (no case, no accents).
  `create table if not exists category_rules (
    id text primary key,
    user_id text not null,
    pattern text not null,
    match_key text not null,
    category_id text not null,
    unique (user_id, match_key)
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
  )`,
  // One workspace per user, seeded at registration.
  `create table if not exists workspaces (
    id text primary key references users(id) on delete cascade,
    name text not null
  )`,
  // Idempotent submission of operations: same key within a workspace never
  // creates a duplicate entry.
  `alter table entries add column if not exists idempotency_key text`,
  `create unique index if not exists entries_user_idempotency on entries (user_id, idempotency_key) where idempotency_key is not null`,
  // An entry is reversed at most once, and category names are unique per
  // workspace (case-insensitive): concurrent requests cannot create twins.
  `create unique index if not exists entries_user_reverses on entries (user_id, reverses) where reverses is not null`,
  `create unique index if not exists categories_user_name on categories (user_id, lower(name))`,
  // Every query is scoped to one workspace.
  `create index if not exists accounts_user on accounts (user_id)`,
  `create index if not exists entries_user_date on entries (user_id, date)`,
  `create index if not exists recurring_payments_user on recurring_payments (user_id)`,
  `create index if not exists loans_user on loans (user_id)`,
  // Amounts are bounded fixed-point: numeric(38,10) with at most 4 decimals
  // (matching the COBOL PIC S9(12)V9(4) arithmetic), so overflow or
  // over-precision is rejected by the database itself.
  `alter table postings alter column amount type numeric(38,10)`,
  `do $$ begin alter table postings add constraint postings_amount_valid check (amount = trunc(amount, 4) and abs(amount) < 1000000000000); exception when duplicate_object then null; end $$`,
  // Posted journal entries and their postings are immutable at the database
  // boundary: corrections are new (reversal) entries.
  `create or replace function dupl3_immutable() returns trigger as $$ begin raise exception 'posted journal entries and postings are immutable'; end $$ language plpgsql`,
  `drop trigger if exists entries_immutable on entries`,
  `create trigger entries_immutable before update or delete on entries for each row execute function dupl3_immutable()`,
  `drop trigger if exists postings_immutable on postings`,
  `create trigger postings_immutable before update or delete on postings for each row execute function dupl3_immutable()`,
  // Balance invariant at the database boundary: every entry has at least two
  // postings summing to zero (checked at commit, once all postings exist).
  `create or replace function dupl3_check_entry() returns trigger as $$ declare cnt int; total numeric; begin select count(*), coalesce(sum(amount), 0) into cnt, total from postings where entry_id = new.id; if cnt < 2 then raise exception 'entry % needs at least two postings', new.id; end if; if total <> 0 then raise exception 'entry % is unbalanced, difference %', new.id, total; end if; return null; end $$ language plpgsql`,
  `drop trigger if exists entries_balanced on entries`,
  `create constraint trigger entries_balanced after insert on entries deferrable initially deferred for each row execute function dupl3_check_entry()`,
  // Workspace isolation at the database boundary: no row may reference an
  // account/category of another workspace.
  `create or replace function dupl3_workspace_refs() returns trigger as $$ begin
    if tg_table_name = 'postings' then
      if not exists (select 1 from accounts a join entries e on e.id = new.entry_id where a.id = new.account_id and a.user_id = e.user_id) then
        raise exception 'posting references an account of another workspace';
      end if;
    end if;
    if tg_table_name = 'entries' then
      if new.category_id is not null and not exists (select 1 from categories c where c.id = new.category_id and c.user_id = new.user_id) then
        raise exception 'entry references a category of another workspace';
      end if;
    end if;
    if tg_table_name = 'budgets' then
      if not exists (select 1 from categories c where c.id = new.category_id and c.user_id = new.user_id) then
        raise exception 'budget references a category of another workspace';
      end if;
    end if;
    if tg_table_name = 'category_rules' then
      if not exists (select 1 from categories c where c.id = new.category_id and c.user_id = new.user_id) then
        raise exception 'rule references a category of another workspace';
      end if;
    end if;
    if tg_table_name = 'recurring_payments' then
      if not exists (select 1 from accounts a where a.id = new.account_id and a.user_id = new.user_id) or not exists (select 1 from categories c where c.id = new.category_id and c.user_id = new.user_id) then
        raise exception 'recurring payment references another workspace';
      end if;
    end if;
    if tg_table_name = 'loans' then
      if (select count(*) from accounts a where a.id in (new.asset_account_id, new.liability_account_id, new.interest_account_id) and a.user_id = new.user_id) <> 3 then
        raise exception 'loan references an account of another workspace';
      end if;
    end if;
    return new;
  end $$ language plpgsql`,
  `drop trigger if exists workspace_refs on postings`,
  `create trigger workspace_refs before insert on postings for each row execute function dupl3_workspace_refs()`,
  `drop trigger if exists workspace_refs on entries`,
  `create trigger workspace_refs before insert on entries for each row execute function dupl3_workspace_refs()`,
  `drop trigger if exists workspace_refs on budgets`,
  `create trigger workspace_refs before insert on budgets for each row execute function dupl3_workspace_refs()`,
  `drop trigger if exists workspace_refs on category_rules`,
  `create trigger workspace_refs before insert or update on category_rules for each row execute function dupl3_workspace_refs()`,
  `drop trigger if exists workspace_refs on recurring_payments`,
  `create trigger workspace_refs before insert on recurring_payments for each row execute function dupl3_workspace_refs()`,
  `drop trigger if exists workspace_refs on loans`,
  `create trigger workspace_refs before insert on loans for each row execute function dupl3_workspace_refs()`
]

export const migrations = Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  for (const statement of statements) {
    yield* sql.unsafe(statement)
  }
})

