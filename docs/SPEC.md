# SettleCheck specification

## Status

This document records requirements confirmed for repository initialization. Reconciliation behavior, persistence, HTTP delivery, and AWS deployment are intentionally not implemented yet.

## Confirmed requirements

- SettleCheck is a payment reconciliation engine.
- The implementation language is TypeScript using strict compiler settings and ESM.
- The repository uses Node.js 22 and pnpm. Node.js 22 replaces the previously approved Node.js 24 target by explicit human direction.
- The reconciliation engine will be pure and framework-independent so it can be shared by local and AWS entry points.
- The future local application will use Express and MySQL.
- The future public AWS demonstration will use a stateless Lambda handler over the same pure reconciliation engine.
- AWS-specific application dependencies and deployment configuration are deferred.
- All monetary values are integer paise represented by JavaScript `number` values that pass `Number.isSafeInteger`.
- Monetary aggregate calculations must detect and reject safe-integer overflow before precision can be lost.
- Unit tests use Vitest. The initial tooling test verifies the test harness only and does not specify application behavior.
- CI performs type checking, linting, unit testing, and building. It does not deploy.
- Docker, Kubernetes, and Redis are out of scope.
- No reconciliation logic, persistence implementation, HTTP endpoint, health endpoint, deployment, or infrastructure provisioning is part of initialization.

## Planned boundaries

- `src/core` will own reconciliation types and rules without dependencies on delivery or persistence frameworks.
- HTTP, database, and Lambda adapters will be added only when their implementation tickets begin.
- Adapters may depend on the core. The core must not depend on adapters.

## Open business questions

The following require human decisions before reconciliation behavior is implemented:

- What input records and fields exist for each payment source and settlement source?
- Which identifiers and fallback attributes determine a match?
- Are matches strictly one-to-one, or are one-to-many and many-to-one matches allowed?
- How should duplicate, missing, reversed, refunded, disputed, partial, or late records be classified?
- Is any amount tolerance allowed? If so, what is the tolerance in integer paise and in which scenarios?
- Which timestamps govern the reconciliation window, and what timezone and boundary rules apply?
- What reconciliation statuses and reason codes must be returned?
- What makes a reconciliation request idempotent?
- What are the maximum permitted value per monetary field, record count, and aggregate amount?
- What audit history, retention, and traceability are required?
- Which malformed inputs should reject the whole request versus an individual record?
- What authentication, authorization, rate limiting, and data-redaction requirements apply to future HTTP and Lambda entry points?
- What MySQL version, schema ownership model, migration process, and transaction guarantees are required?

