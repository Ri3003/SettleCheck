import {
  TRANSACTION_TYPES,
  type BankCredit,
  type GatewayRecord,
  type TransactionType,
} from './contracts.js';

export class ValidationError extends Error {
  public readonly field: string;

  public constructor(field: string, reason: string) {
    super(`${field}: ${reason}`);
    this.name = 'ValidationError';
    this.field = field;
  }
}

function requireObject(input: unknown, field: string): Record<string, unknown> {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new ValidationError(field, 'must be a non-null object and not an array');
  }

  return input as Record<string, unknown>;
}

function requireIdentifier(input: unknown, field: string): string {
  if (typeof input !== 'string') {
    throw new ValidationError(field, 'is required and must be a string');
  }

  if (input.length === 0) {
    throw new ValidationError(field, 'must be a nonempty string');
  }

  if (input.trim() !== input) {
    throw new ValidationError(field, 'must not have leading or trailing whitespace');
  }

  return input;
}

function requireAmountPaise(input: unknown, field: string): number {
  if (typeof input !== 'number') {
    throw new ValidationError(
      field,
      'must be a number containing an integer amount in paise; coercion is not supported',
    );
  }

  if (!Number.isSafeInteger(input)) {
    throw new ValidationError(field, 'must be a safe integer amount in paise');
  }

  if (input < 0) {
    throw new ValidationError(field, 'must be nonnegative');
  }

  return input;
}

function isTransactionType(input: unknown): input is TransactionType {
  return TRANSACTION_TYPES.some((transactionType) => transactionType === input);
}

function requireTransactionType(input: unknown): TransactionType {
  if (!isTransactionType(input)) {
    throw new ValidationError(
      'type',
      `must be one of ${TRANSACTION_TYPES.join(', ')}`,
    );
  }

  return input;
}

export function validateGatewayRecord(input: unknown): GatewayRecord {
  const record = requireObject(input, 'gatewayRecord');

  return {
    transactionLineId: requireIdentifier(
      record.transactionLineId,
      'transactionLineId',
    ),
    settlementId: requireIdentifier(record.settlementId, 'settlementId'),
    utr: requireIdentifier(record.utr, 'utr'),
    type: requireTransactionType(record.type),
    amountPaise: requireAmountPaise(record.amountPaise, 'amountPaise'),
  };
}

export function validateBankCredit(input: unknown): BankCredit {
  const record = requireObject(input, 'bankCredit');

  return {
    creditId: requireIdentifier(record.creditId, 'creditId'),
    utr: requireIdentifier(record.utr, 'utr'),
    amountPaise: requireAmountPaise(record.amountPaise, 'amountPaise'),
  };
}

