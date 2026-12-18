# SettleCheck repository instructions

These instructions apply to the entire repository.

## Repository conventions

- Use Node.js 22 and pnpm. Do not create or update npm, Yarn, or Bun lockfiles.
- Keep the repository ESM-only and TypeScript-strict. Do not weaken compiler or lint rules to bypass an error.
- Run `pnpm check` before declaring implementation work complete.
- Add dependencies only when an approved ticket has a concrete need for them.
- Keep generated output, coverage data, local environment files, and credentials out of version control.

## Architectural boundaries

- `src/core` contains the pure reconciliation engine. It must not import Express, MySQL, AWS SDKs, Lambda event types, filesystem APIs, network clients, or environment configuration.
- HTTP, database, and AWS adapters must be introduced only by their respective implementation tickets and must depend on the core, never the reverse.
- Keep transport parsing, persistence mapping, and business decisions in separate modules when those layers are introduced.
- Do not implement speculative abstractions or business rules.

## Money and arithmetic

- Represent every monetary value as an integer number of paise. Do not use rupees, floating-point fractions, decimal libraries, or alternative decimal representations.
- Validate monetary inputs with `Number.isSafeInteger` before using them.
- Reject unsafe, non-integer, non-finite, or out-of-range monetary values.
- Guard every monetary aggregate against exceeding `Number.MIN_SAFE_INTEGER` or `Number.MAX_SAFE_INTEGER`; never allow silent overflow or loss of precision.

## Testing requirements

- Add unit tests for every business rule, boundary condition, invalid input, and overflow path.
- Clearly label tooling smoke tests so they are not mistaken for application behavior coverage.
- Keep core unit tests independent of databases, HTTP servers, AWS services, clocks, and networks.
- Add integration tests only when an adapter implementation ticket introduces an integration boundary.

## Security constraints

- Never commit secrets, credentials, tokens, production data, or populated `.env` files.
- Treat all external input as untrusted and validate it at the system boundary.
- Use parameterized SQL exclusively when database persistence is introduced.
- Avoid logging payment payloads, credentials, or sensitive customer data.
- Do not disable security checks merely to make CI pass.

## Human approval requirements

- Do not commit, push, merge, publish, deploy, or provision infrastructure without explicit human approval.
- Do not modify global system configuration or install global software without explicit human approval.
- Obtain human approval before adding production dependencies, changing the Node.js major version, changing monetary representation, modifying database schemas, or introducing AWS resources.
- Record unresolved business rules as open questions in `docs/SPEC.md`; do not invent an answer.

