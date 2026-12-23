# Database migrations

SettleCheck uses manually applied, ordered SQL migrations. The EC2 deployment
script deliberately does not apply them. Apply every new migration once, in
numeric filename order, before the first application deployment that needs it.

The supported database is MySQL 8.4 LTS. The migrations rely on InnoDB,
`utf8mb4_0900_bin`, enforced `CHECK` constraints, JSON columns, and fractional
timestamp precision. MariaDB and older MySQL releases are not supported.

Apply migrations in numeric order using a schema-owner account. MySQL DDL causes
implicit commits, so each migration is a one-time schema operation rather than
part of the application's reconciliation transaction. Back up nonempty
environments and plan an appropriate maintenance window before applying schema
changes. The runtime account should not receive schema-change privileges.

## Apply `001_initial_schema.sql` with phpMyAdmin

1. Sign in to phpMyAdmin with an account authorized to create tables, indexes,
   constraints, and foreign keys in the `settlecheck` database. Do not use the
   restricted runtime application account unless it has explicitly been granted
   those migration privileges.
2. Select the `settlecheck` database in the left sidebar.
3. Open **Import**, choose `migrations/001_initial_schema.sql`, keep the format as
   SQL, and select **Import**.
4. Confirm that phpMyAdmin reports success. The migration intentionally does not
   create or select a database, and it contains no destructive statements.

This initial migration is not idempotent: apply it once to an empty schema. If
any target table already exists, stop and inspect it rather than dropping or
overwriting it.

## Verify the schema

Run these read-only queries from phpMyAdmin's **SQL** tab after selecting
`settlecheck`.

All four tables:

```sql
SELECT table_name
FROM information_schema.tables
WHERE table_schema = 'settlecheck'
  AND table_name IN (
    'reconciliation_runs',
    'gateway_records',
    'bank_credits',
    'reconciliation_results'
  )
ORDER BY table_name;
```

Primary keys:

```sql
SELECT table_name, constraint_name, constraint_type
FROM information_schema.table_constraints
WHERE constraint_schema = 'settlecheck'
  AND constraint_type = 'PRIMARY KEY'
ORDER BY table_name, constraint_name;
```

Foreign keys and their targets:

```sql
SELECT
  table_name,
  constraint_name,
  column_name,
  referenced_table_name,
  referenced_column_name
FROM information_schema.key_column_usage
WHERE constraint_schema = 'settlecheck'
  AND referenced_table_name IS NOT NULL
ORDER BY table_name, constraint_name, ordinal_position;
```

Indexes, including composite column order:

```sql
SELECT
  table_name,
  index_name,
  non_unique,
  seq_in_index,
  column_name
FROM information_schema.statistics
WHERE table_schema = 'settlecheck'
  AND table_name IN (
    'reconciliation_runs',
    'gateway_records',
    'bank_credits',
    'reconciliation_results'
  )
ORDER BY table_name, index_name, seq_in_index;
```

Unique constraints:

```sql
SELECT table_name, constraint_name, constraint_type
FROM information_schema.table_constraints
WHERE constraint_schema = 'settlecheck'
  AND constraint_type = 'UNIQUE'
ORDER BY table_name, constraint_name;
```

## Future TypeScript mapping note

MySQL `BIGINT` can represent values outside JavaScript's safe-integer range.
When the repository layer is introduced, configure `mysql2` with
`supportBigNumbers: true` and `bigNumberStrings: true` so every `BIGINT` arrives
without precision loss. Prefer keeping database IDs as strings or `bigint`. If a
`BIGINT` must become a TypeScript `number`, parse the string with `BigInt`, check
it against `Number.MIN_SAFE_INTEGER` and `Number.MAX_SAFE_INTEGER`, and only then
call `Number(...)`. Do not rely on an implicit or unchecked conversion. The
schema's amount checks align stored monetary values with the engine's
safe-integer contract, but the read boundary must still validate them.

## Apply `002_add_request_fingerprint.sql`

After `001_initial_schema.sql` has been applied, import
`migrations/002_add_request_fingerprint.sql` through phpMyAdmin using the same
authorized migration account. Do not re-run `001`.

The migration adds a nullable SHA-256 request fingerprint to
`reconciliation_runs`. It does not update or delete existing rows. Existing
rows retain `NULL` because their original request payload cannot be reconstructed
reliably from potentially deduplicated results. SC-012 refuses replay of a
legacy idempotency key with a `NULL` fingerprint because equivalence cannot be
proven safely.

Migration `002` is also not idempotent. Apply it exactly once after `001`; if the
column or constraint already exists, stop and inspect the schema rather than
retrying or dropping objects.

Verify the column and check constraint with:

```sql
SELECT column_name, column_type, is_nullable, collation_name
FROM information_schema.columns
WHERE table_schema = 'settlecheck'
  AND table_name = 'reconciliation_runs'
  AND column_name = 'request_fingerprint';

SELECT constraint_name, check_clause
FROM information_schema.check_constraints
WHERE constraint_schema = 'settlecheck'
  AND constraint_name = 'chk_reconciliation_runs_request_fingerprint';
```

## Automated integration tests

`tests/integration/mysql-persistence.test.ts` covers real MySQL persistence,
rollback, idempotent replay and conflict handling, and concurrent requests. It
is opt-in and refuses to run unless `TEST_DB_NAME` identifies a dedicated test
schema distinct from `DB_NAME` with both migrations applied.

The live automated integration suite has not yet been executed because a
dedicated test schema was not available. Do not enable it against the populated
development database. Unit and HTTP tests remain part of the default
`pnpm check` workflow.
