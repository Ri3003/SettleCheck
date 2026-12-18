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
- These rules are documented but matching, duplicate detection, and aggregation are not part of SC-001.

## Planned boundaries

- `src/core` will own reconciliation types and rules without dependencies on delivery or persistence frameworks.
- HTTP, database, and Lambda adapters will be added only when their implementation tickets begin.
- Adapters may depend on the core. The core must not depend on adapters.

## Open business questions

The following require human decisions before reconciliation behavior is implemented:

- How should duplicate, missing, reversed, refunded, disputed, partial, or late records be classified?
- Is any amount tolerance allowed? If so, what is the tolerance in integer paise and in which scenarios?
- Which timestamps govern the reconciliation window, and what timezone and boundary rules apply?
- Are reason codes required in addition to the confirmed reconciliation statuses?
- What makes a reconciliation request idempotent?
- What are the maximum permitted record count and aggregate amount within the safe-integer range?
- What audit history, retention, and traceability are required?
- Which malformed inputs should reject the whole request versus an individual record?
- What authentication, authorization, rate limiting, and data-redaction requirements apply to future HTTP and Lambda entry points?
- What MySQL version, schema ownership model, migration process, and transaction guarantees are required?

