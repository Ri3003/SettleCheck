# SettleCheck specification

## Status

The pure reconciliation engine, MySQL persistence service, and local Express
HTTP API are implemented. AWS delivery, deployment, and infrastructure
provisioning remain deferred.

## Confirmed requirements

- SettleCheck is a payment reconciliation engine.
- The implementation language is TypeScript using strict compiler settings and ESM.
- The repository uses Node.js 22 and pnpm. Node.js 22 replaces the previously approved Node.js 24 target by explicit human direction.
- The reconciliation engine will be pure and framework-independent so it can be shared by local and AWS entry points.
- The local application uses Express and MySQL 8.4 LTS.
- The future public AWS demonstration will use a stateless Lambda handler over the same pure reconciliation engine.
- AWS-specific application dependencies and deployment configuration are deferred.
- All monetary values are integer paise represented by JavaScript `number` values that pass `Number.isSafeInteger`.
- Monetary aggregate calculations must detect and reject safe-integer overflow before precision can be lost.
- Unit tests use Vitest. The initial tooling test verifies the test harness only and does not specify application behavior.
- CI performs type checking, linting, unit testing, and building. It does not deploy.
- Docker, Kubernetes, and Redis are out of scope.
- No AWS endpoint, deployment, or infrastructure provisioning is implemented
  yet.

## Reconciliation data contracts

### Gateway record

A gateway record contains:

- `transactionLineId`: nonempty string without leading or trailing whitespace
- `settlementId`: nonempty string without leading or trailing whitespace
- `utr`: nonempty string without leading or trailing whitespace
- `type`: `PAYMENT`, `REFUND`, or `FEE`
- `amountPaise`: nonnegative safe integer amount in paise; zero is allowed

### Bank credit

A bank credit contains:

- `creditId`: nonempty string without leading or trailing whitespace
- `utr`: nonempty string without leading or trailing whitespace
- `amountPaise`: nonnegative safe integer amount in paise; zero is allowed

Bank-credit input contains credits only and therefore has no transaction type.

### Reconciliation report entry

A report entry contains:

- `utr`: string
- `settlementIds`: array of the distinct settlement identifiers involved
- `bankCreditIds`: array of the distinct bank-credit identifiers involved
- `expectedAmountPaise`: integer paise or `null`
- `actualAmountPaise`: integer paise or `null`
- `differencePaise`: integer paise or `null`
- `status`: `MATCHED`, `MISMATCH`, `MISSING_CREDIT`, `UNEXPECTED_CREDIT`, or `AMBIGUOUS`

Runtime validators accept `unknown`, reject non-object inputs and invalid fields with a `ValidationError`, preserve identifier case, perform no coercion or normalization, and return records containing only defined fields.

## Confirmed reconciliation rules

- Produce one report entry for each distinct UTR appearing across both datasets.
- Report identifier arrays retain the distinct identifiers involved in matching and ambiguity.
- `null` means that an amount is unavailable or ambiguous; it does not mean zero.
- When both sides are present and unambiguous, difference is actual amount minus expected amount.
- Missing and unexpected credits have a `null` difference.
- Multiple distinct settlements or multiple distinct bank credits sharing a UTR produce an `AMBIGUOUS` entry.
- An ambiguous entry retains a side's amount only when exactly one settlement or credit exists on that side. Its difference is always `null`.
- Matching, duplicate detection, aggregation, and reconciliation are implemented
  by the pure core.

## Current boundaries

- `src/core` owns reconciliation types and rules without dependencies on
  delivery or persistence frameworks.
- Database configuration, repository mapping, and transactional orchestration
  live outside the core and depend on it.
- The Express adapter lives in `src/http` and delegates reconciliation and
  persistence decisions to the service layer. The Lambda adapter remains
  deferred. Adapters may depend on the core; the core must not depend on
  adapters.

## Transaction and idempotency behavior

- A reconciliation run, its raw inputs, results, and completed status are
  persisted in one MySQL transaction on one connection.
- MySQL 8.4 LTS is the supported database. Migrations `001` and `002` must be
  applied in order before the persistence service is used.
- The unique `idempotency_key` constraint arbitrates concurrent requests. The
  service does not rely on a SELECT-before-INSERT check.
- Idempotency keys are nonempty strings of at most 255 Unicode characters with
  no leading or trailing whitespace. They are validated before a database
  connection is acquired.
- SC-012 request fingerprints are lowercase SHA-256 digests of a versioned,
  canonical representation of validated input fields. Unknown input properties
  do not affect equivalence. Record order, identifier case, and duplicate
  multiplicity are significant. Zero and JavaScript negative zero are equivalent
  because JSON represents both as `0`.
- After a duplicate-key error, the failed transaction is rolled back and a fresh
  connection reads the committed run. Matching completed requests return their
  stored report; different fingerprints are rejected.
- Runs created before migration `002_add_request_fingerprint.sql` retain a `NULL`
  fingerprint. Reusing one of those keys is rejected because its original input
  cannot be proven equivalent without inventing data.
- If the connection is lost during `COMMIT`, a fresh connection checks for a
  matching completed run. If no definitive outcome is visible, the service
  returns a retryable outcome-unknown error and does not claim success or
  failure.
- A matching `PROCESSING` run, a temporarily invisible outcome, or a recovery
  read failure is retryable with the same key and payload. The service performs
  one recovery read per call; callers decide retry timing.
- Normal failures before a confirmed commit roll back the entire transaction, so
  the current service does not persist `FAILED` runs. The schema reserves
  `FAILED` for an explicitly recorded terminal failure. If such a row exists,
  reuse of its key is a definitive non-retryable failure.
- Persistence is atomic only within the single MySQL transaction. The service
  does not claim success after an indeterminate commit unless a fresh connection
  observes the matching completed run.

## HTTP delivery

- `GET /health` is a process-liveness endpoint and does not query MySQL.
- `POST /api/reconciliations` requires an `Idempotency-Key` header and JSON arrays
  named `gatewayRecords` and `bankCredits`. It delegates to the existing
  reconciliation service and returns the stored run ID and report.
- `GET /api/reconciliations/:id` loads a completed persisted run by its positive
  decimal database ID.
- Equivalent first and replayed POST requests both return HTTP 200 because the
  service intentionally exposes the same idempotent result rather than transport
  creation metadata.
- Request, record, and identifier validation failures return 400; missing runs
  return 404; idempotency conflicts and terminal failed runs return 409;
  retryable outcomes return 503; and unexpected errors return 500 without
  exposing internal details.
- RSA public-key retrieval for SHA-2 authentication is disabled by default. It
  can be enabled explicitly for non-production local development with
  `DB_ALLOW_PUBLIC_KEY_RETRIEVAL=true`. Production rejects that option and must
  use TLS or a pinned server key.

## Open business questions

The following remain unresolved for future delivery and operational work:

- How should duplicate, missing, reversed, refunded, disputed, partial, or late records be classified?
- Is any amount tolerance allowed? If so, what is the tolerance in integer paise and in which scenarios?
- Which timestamps govern the reconciliation window, and what timezone and boundary rules apply?
- Are reason codes required in addition to the confirmed reconciliation statuses?
- What maximum lengths are permitted for gateway, settlement, credit, and UTR
  identifiers? The schema currently imposes a `VARCHAR(255)` storage limit, but
  the future system boundary still needs an explicitly approved rule.
- What are the maximum permitted record count and aggregate amount within the safe-integer range?
- What audit history, retention, and traceability are required?
- Which malformed inputs should reject the whole request versus an individual record?
- What authentication, authorization, rate limiting, and data-redaction requirements apply to future HTTP and Lambda entry points?
- What production schema ownership, backup, migration rollout, and recovery
  procedures are required?

