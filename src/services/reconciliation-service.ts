import { createHash } from 'node:crypto';

import { pool } from '../config/db.js';
import { runReconciliation } from '../core/engine.js';
import {
  validateBankCredit,
  validateGatewayRecord,
} from '../core/validation.js';
import {
  createReconciliationRun,
  findReconciliationRunById,
  findReconciliationRunByIdempotencyKey,
  getReconciliationResults,
  insertBankCredits,
  insertGatewayRecords,
  insertReconciliationResults,
  updateReconciliationRunStatus,
} from '../db/reconciliation-repository.js';

import type {
  BankCredit,
  GatewayRecord,
  ReconciliationReportEntry,
} from '../core/contracts.js';
import type {
  ReconciliationRunId,
  RepositoryConnection,
} from '../db/reconciliation-repository.js';

interface TransactionConnection extends RepositoryConnection {
  beginTransaction(): Promise<void>;
  commit(): Promise<void>;
  rollback(): Promise<void>;
  release(): void;
}

interface TransactionPool {
  getConnection(): Promise<TransactionConnection>;
}

type RecoveryReason = 'DUPLICATE_KEY' | 'UNCERTAIN_COMMIT';

export interface PersistedReconciliation {
  runId: ReconciliationRunId;
  report: ReconciliationReportEntry[];
}

export const MAX_IDEMPOTENCY_KEY_LENGTH = 255;

export class IdempotencyConflictError extends Error {
  public readonly retryable = false;

  public constructor(message: string) {
    super(message);
    this.name = 'IdempotencyConflictError';
  }
}

export class RetryableReconciliationError extends Error {
  public readonly retryable = true;

  public constructor(message: string, cause: unknown) {
    super(message, { cause });
    this.name = 'RetryableReconciliationError';
  }
}

export class ReconciliationRunFailedError extends Error {
  public readonly retryable = false;

  public constructor(message: string) {
    super(message);
    this.name = 'ReconciliationRunFailedError';
  }
}

export class ReconciliationNotFoundError extends Error {
  public readonly retryable = false;

  public constructor(message: string) {
    super(message);
    this.name = 'ReconciliationNotFoundError';
  }
}

const transactionPool = pool as unknown as TransactionPool;

export function validateIdempotencyKey(input: unknown): string {
  if (typeof input !== 'string') {
    throw new TypeError('idempotencyKey must be a string');
  }

  if (input.length === 0) {
    throw new TypeError('idempotencyKey must not be empty');
  }

  if (input.trim() !== input) {
    throw new TypeError(
      'idempotencyKey must not have leading or trailing whitespace',
    );
  }

  if ([...input].length > MAX_IDEMPOTENCY_KEY_LENGTH) {
    throw new RangeError(
      `idempotencyKey must be at most ${MAX_IDEMPOTENCY_KEY_LENGTH} characters`,
    );
  }

  return input;
}

export function validateReconciliationRunId(input: unknown): string {
  if (typeof input !== 'string' || !/^[1-9]\d*$/.test(input)) {
    throw new TypeError(
      'reconciliationRunId must be a positive decimal string',
    );
  }

  return input;
}

export function createRequestFingerprint(
  gatewayRecords: readonly GatewayRecord[],
  bankCredits: readonly BankCredit[],
): string {
  const canonicalRequest = {
    version: 1,
    gatewayRecords: gatewayRecords.map((record) => [
      record.transactionLineId,
      record.settlementId,
      record.utr,
      record.type,
      record.amountPaise,
    ]),
    bankCredits: bankCredits.map((credit) => [
      credit.creditId,
      credit.utr,
      credit.amountPaise,
    ]),
  };

  return createHash('sha256')
    .update(JSON.stringify(canonicalRequest), 'utf8')
    .digest('hex');
}

function isDuplicateKeyError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false;
  }

  const mysqlError = error as { code?: unknown; errno?: unknown };
  return mysqlError.code === 'ER_DUP_ENTRY' || mysqlError.errno === 1062;
}

async function recoverCommittedReconciliation(
  idempotencyKey: string,
  requestFingerprint: string,
  reason: RecoveryReason,
  originalError: unknown,
): Promise<PersistedReconciliation> {
  let connection: TransactionConnection;

  try {
    connection = await transactionPool.getConnection();
  } catch (error) {
    throw new RetryableReconciliationError(
      'Could not establish the reconciliation outcome; retry with the same idempotency key',
      error,
    );
  }

  try {
    const existing = await findReconciliationRunByIdempotencyKey(
      connection,
      idempotencyKey,
    );

    if (existing === null) {
      throw new RetryableReconciliationError(
        'No committed reconciliation run is visible yet; retry with the same idempotency key',
        originalError,
      );
    }

    if (existing.requestFingerprint === null) {
      throw new IdempotencyConflictError(
        'The idempotency key belongs to a legacy run whose input cannot be verified',
      );
    }

    if (existing.requestFingerprint !== requestFingerprint) {
      throw new IdempotencyConflictError(
        'The idempotency key was already used with different input',
      );
    }

    if (existing.status !== 'COMPLETED') {
      if (existing.status === 'FAILED') {
        throw new ReconciliationRunFailedError(
          'The matching reconciliation run has failed and cannot be retried with the same idempotency key',
        );
      }

      throw new RetryableReconciliationError(
        `The matching reconciliation run is ${existing.status}; retry later with the same idempotency key`,
        originalError,
      );
    }

    const report = await getReconciliationResults(connection, existing.id);
    return { runId: existing.id, report };
  } catch (error) {
    if (
      error instanceof IdempotencyConflictError
      || error instanceof ReconciliationRunFailedError
      || error instanceof RetryableReconciliationError
    ) {
      throw error;
    }

    throw new RetryableReconciliationError(
      `Could not verify the ${reason === 'UNCERTAIN_COMMIT' ? 'commit' : 'duplicate-key'} outcome; retry with the same idempotency key`,
      error,
    );
  } finally {
    try {
      connection.release();
    } catch {
      // The recovery query outcome is already known; release has no DB effect.
    }
  }
}

export async function reconcileAndPersist(
  gatewayRecords: unknown[],
  bankCredits: unknown[],
  idempotencyKey: unknown,
): Promise<PersistedReconciliation> {
  const validIdempotencyKey = validateIdempotencyKey(idempotencyKey);
  const validGatewayRecords = gatewayRecords.map(validateGatewayRecord);
  const validBankCredits = bankCredits.map(validateBankCredit);
  const report = runReconciliation(validGatewayRecords, validBankCredits);
  const requestFingerprint = createRequestFingerprint(
    validGatewayRecords,
    validBankCredits,
  );

  const connection = await transactionPool.getConnection();
  let outcome: PersistedReconciliation | undefined;
  let operationError: unknown;
  let recoveryReason: RecoveryReason | undefined;
  let phase: 'BEGIN' | 'CREATE' | 'WRITE' | 'COMMIT' = 'BEGIN';

  try {
    await connection.beginTransaction();

    phase = 'CREATE';
    const runId = await createReconciliationRun(
      connection,
      validIdempotencyKey,
      requestFingerprint,
    );

    phase = 'WRITE';
    await insertGatewayRecords(connection, runId, validGatewayRecords);
    await insertBankCredits(connection, runId, validBankCredits);
    await insertReconciliationResults(connection, runId, report);

    const completed = await updateReconciliationRunStatus(
      connection,
      runId,
      'COMPLETED',
    );

    if (!completed) {
      throw new Error('Created reconciliation run could not be marked COMPLETED');
    }

    phase = 'COMMIT';
    await connection.commit();
    outcome = { runId, report };
  } catch (error) {
    operationError = error;

    if (phase === 'CREATE' && isDuplicateKeyError(error)) {
      recoveryReason = 'DUPLICATE_KEY';
    } else if (phase === 'COMMIT') {
      recoveryReason = 'UNCERTAIN_COMMIT';
    }

    try {
      await connection.rollback();
    } catch {
      // Preserve the primary error; recovery uses a fresh connection.
    }
  } finally {
    try {
      connection.release();
    } catch {
      // A fresh connection is used below when outcome recovery is required.
    }
  }

  if (outcome !== undefined) {
    return outcome;
  }

  if (recoveryReason !== undefined) {
    return recoverCommittedReconciliation(
      validIdempotencyKey,
      requestFingerprint,
      recoveryReason,
      operationError,
    );
  }

  throw operationError;
}

export async function getPersistedReconciliation(
  runId: unknown,
): Promise<PersistedReconciliation> {
  const validRunId = validateReconciliationRunId(runId);
  const connection = await transactionPool.getConnection();

  try {
    const run = await findReconciliationRunById(connection, validRunId);

    if (run === null) {
      throw new ReconciliationNotFoundError(
        'The reconciliation run does not exist',
      );
    }

    if (run.status === 'FAILED') {
      throw new ReconciliationRunFailedError(
        'The reconciliation run has failed',
      );
    }

    if (run.status === 'PROCESSING') {
      throw new RetryableReconciliationError(
        'The reconciliation run is still processing; retry later',
        undefined,
      );
    }

    const report = await getReconciliationResults(connection, validRunId);
    return { runId: validRunId, report };
  } finally {
    try {
      connection.release();
    } catch {
      // The read outcome is already known; release has no database effect.
    }
  }
}
