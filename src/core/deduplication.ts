import type {
  GatewayRecord,
  BankCredit,
} from './contracts.js';

export class DuplicateConflictError extends Error {
  constructor(public readonly recordId: string) {
    super(`Conflicting duplicate: ${recordId}`);
    this.name = 'DuplicateConflictError';
  }
}

function areBankCreditsEqual(
  existing: BankCredit,
  incoming: BankCredit
): boolean {
  return (
    existing.creditId === incoming.creditId &&
    existing.utr === incoming.utr &&
    existing.amountPaise === incoming.amountPaise
  );
}

function areGatewayRecordsEqual(
  existing: GatewayRecord,
  incoming: GatewayRecord
): boolean {
  return (
    existing.transactionLineId === incoming.transactionLineId &&
    existing.settlementId === incoming.settlementId &&
    existing.utr === incoming.utr &&
    existing.type === incoming.type &&
    existing.amountPaise === incoming.amountPaise
  );
}

export function deduplicateGatewayRecords(
  records: GatewayRecord[]
): GatewayRecord[] {

  const seen = new Map<string, GatewayRecord>();

  for (const record of records) {

    const key = record.transactionLineId;

    const existing = seen.get(key);

    if (existing === undefined) {
      seen.set(key, record);
    } else {
      if (!areGatewayRecordsEqual(existing, record)) {
        throw new DuplicateConflictError(key);;
      }
    }
  }

  return Array.from(seen.values());
}

export function deduplicateBankCredits(
  records: BankCredit[]
): BankCredit[] {
  const seen = new Map<string, BankCredit>();

  for (const record of records) {
    const key = record.creditId;
    const existing = seen.get(key);

    if (existing === undefined) {
      seen.set(key, record);
    } else {
      if (!areBankCreditsEqual(existing, record)) {
        throw new DuplicateConflictError(key);;
      }
    }
  }

  return Array.from(seen.values());
}