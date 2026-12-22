import { beforeEach, describe, expect, it, vi } from 'vitest';

const poolMocks = vi.hoisted(() => ({
  getConnection: vi.fn(),
}));

vi.mock('../../../src/config/db.js', () => ({
  pool: {
    getConnection: poolMocks.getConnection,
  },
}));

import {
  createRequestFingerprint,
  getPersistedReconciliation,
  IdempotencyConflictError,
  MAX_IDEMPOTENCY_KEY_LENGTH,
  ReconciliationRunFailedError,
  reconcileAndPersist,
  RetryableReconciliationError,
  validateIdempotencyKey,
  validateReconciliationRunId,
} from '../../../src/services/reconciliation-service.js';

import type { BankCredit, GatewayRecord } from '../../../src/core/contracts.js';

const gatewayRecord: GatewayRecord = {
  transactionLineId: 'T001',
  settlementId: 'S001',
  utr: 'UTR001',
  type: 'PAYMENT',
  amountPaise: 10000,
};

const bankCredit: BankCredit = {
  creditId: 'B001',
  utr: 'UTR001',
  amountPaise: 10000,
};

function operationName(sql: string): string {
  if (sql.includes('INSERT INTO reconciliation_runs')) return 'create-run';
  if (sql.includes('LAST_INSERT_ID')) return 'read-run-id';
  if (sql.includes('FROM reconciliation_runs')) return 'find-existing-run';
  if (sql.includes('FROM reconciliation_results')) return 'load-results';
  if (sql.includes('INSERT INTO gateway_records')) return 'insert-gateway';
  if (sql.includes('INSERT INTO bank_credits')) return 'insert-bank';
  if (sql.includes('INSERT INTO reconciliation_results')) return 'insert-results';
  if (sql.includes('UPDATE reconciliation_runs')) return 'complete-run';
  return 'unknown-sql';
}

function createTransactionHarness(
  failure?: { operation: string; error: Error },
  rollbackError?: Error,
  zeroAffectedOperation?: string,
) {
  const events: string[] = [];
  const execute = vi.fn(
    async (
      sql: string,
      values?: readonly unknown[],
    ): Promise<[unknown, unknown]> => {
      void values;
      const operation = operationName(sql);
      events.push(operation);

      if (failure?.operation === operation) {
        throw failure.error;
      }

      if (operation === 'read-run-id') {
        return [[{ id: '101' }], []];
      }

      return [{
        affectedRows: operation === zeroAffectedOperation ? 0 : 1,
      }, []];
    },
  );
  const connection = {
    execute,
    beginTransaction: vi.fn(async () => {
      events.push('begin');

      if (failure?.operation === 'begin') {
        throw failure.error;
      }
    }),
    commit: vi.fn(async () => {
      events.push('commit');

      if (failure?.operation === 'commit') {
        throw failure.error;
      }
    }),
    rollback: vi.fn(async () => {
      events.push('rollback');

      if (rollbackError !== undefined) {
        throw rollbackError;
      }
    }),
    release: vi.fn(() => {
      events.push('release');
    }),
  };

  poolMocks.getConnection.mockImplementationOnce(async () => {
    events.push('acquire');
    return connection;
  });

  return { connection, events, execute };
}

interface RecoveryRun {
  id: string;
  requestFingerprint: string | null;
  status: 'PROCESSING' | 'COMPLETED' | 'FAILED';
}

function queueRecoveryConnection(
  events: string[],
  run: RecoveryRun | null,
) {
  const execute = vi.fn(
    async (sql: string): Promise<[unknown, unknown]> => {
      const operation = operationName(sql);
      events.push(operation);

      if (operation === 'find-existing-run') {
        return [run === null ? [] : [run], []];
      }

      if (operation === 'load-results') {
        return [[{
          utr: 'UTR001',
          settlementIds: '["S001"]',
          bankCreditIds: '["B001"]',
          expectedAmountPaise: '10000',
          actualAmountPaise: '10000',
          differencePaise: '0',
          status: 'MATCHED',
        }], []];
      }

      throw new Error(`Unexpected recovery SQL: ${sql}`);
    },
  );
  const connection = {
    execute,
    beginTransaction: vi.fn(),
    commit: vi.fn(),
    rollback: vi.fn(),
    release: vi.fn(() => {
      events.push('recovery-release');
    }),
  };

  poolMocks.getConnection.mockImplementationOnce(async () => {
    events.push('recovery-acquire');
    return connection;
  });

  return connection;
}

describe('reconcileAndPersist (mocked MySQL unit tests)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('validates idempotency keys against the schema boundary', () => {
    expect(validateIdempotencyKey('request-001')).toBe('request-001');
    expect(validateIdempotencyKey('😀'.repeat(MAX_IDEMPOTENCY_KEY_LENGTH)))
      .toHaveLength(MAX_IDEMPOTENCY_KEY_LENGTH * 2);

    for (const invalid of [undefined, null, 1, '', ' leading', 'trailing ', '\tkey']) {
      expect(() => validateIdempotencyKey(invalid)).toThrow();
    }

    expect(() => validateIdempotencyKey(
      'a'.repeat(MAX_IDEMPOTENCY_KEY_LENGTH + 1),
    )).toThrow('at most 255 characters');
    expect(() => validateIdempotencyKey(
      '😀'.repeat(MAX_IDEMPOTENCY_KEY_LENGTH + 1),
    )).toThrow('at most 255 characters');
  });

  it('rejects an invalid idempotency key before acquiring a connection', async () => {
    await expect(
      reconcileAndPersist([gatewayRecord], [bankCredit], ' invalid'),
    ).rejects.toThrow('leading or trailing whitespace');

    expect(poolMocks.getConnection).not.toHaveBeenCalled();
  });

  it('validates persisted reconciliation run IDs', () => {
    expect(validateReconciliationRunId('9007199254740992'))
      .toBe('9007199254740992');

    for (const invalid of [undefined, 1, '', '0', '-1', '1.5', ' 1']) {
      expect(() => validateReconciliationRunId(invalid)).toThrow(
        'positive decimal string',
      );
    }
  });

  it('loads a completed persisted reconciliation and releases the connection', async () => {
    const execute = vi.fn()
      .mockResolvedValueOnce([[
        {
          id: '42',
          requestFingerprint: 'a'.repeat(64),
          status: 'COMPLETED',
        },
      ], []])
      .mockResolvedValueOnce([[
        {
          utr: 'UTR001',
          settlementIds: '["S001"]',
          bankCreditIds: '["B001"]',
          expectedAmountPaise: '10000',
          actualAmountPaise: '10000',
          differencePaise: '0',
          status: 'MATCHED',
        },
      ], []]);
    const release = vi.fn();
    poolMocks.getConnection.mockResolvedValueOnce({ execute, release });

    await expect(getPersistedReconciliation('42')).resolves.toMatchObject({
      runId: '42',
      report: [{ status: 'MATCHED' }],
    });
    expect(release).toHaveBeenCalledOnce();
  });

  it('rejects a missing persisted run and releases the connection', async () => {
    const execute = vi.fn().mockResolvedValueOnce([[], []]);
    const release = vi.fn();
    poolMocks.getConnection.mockResolvedValueOnce({ execute, release });

    await expect(getPersistedReconciliation('404')).rejects.toMatchObject({
      name: 'ReconciliationNotFoundError',
      retryable: false,
    });
    expect(release).toHaveBeenCalledOnce();
  });

  it('creates deterministic fingerprints while preserving record order', () => {
    const secondRecord: GatewayRecord = {
      ...gatewayRecord,
      transactionLineId: 'T002',
    };
    const fingerprint = createRequestFingerprint(
      [gatewayRecord, secondRecord],
      [bankCredit],
    );

    expect(fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(
      createRequestFingerprint(
        [{ ...gatewayRecord }, { ...secondRecord }],
        [{ ...bankCredit }],
      ),
    ).toBe(fingerprint);
    expect(
      createRequestFingerprint(
        [secondRecord, gatewayRecord],
        [bankCredit],
      ),
    ).not.toBe(fingerprint);
  });

  it('fingerprints only defined fields while preserving case and multiplicity', () => {
    const base = createRequestFingerprint([gatewayRecord], [bankCredit]);
    const gatewayWithUnknown = {
      ...gatewayRecord,
      ignored: 'value',
    } satisfies GatewayRecord & { ignored: string };
    const creditWithUnknown = {
      ...bankCredit,
      ignored: 'value',
    } satisfies BankCredit & { ignored: string };
    const withUnknownProperties = createRequestFingerprint(
      [gatewayWithUnknown],
      [creditWithUnknown],
    );

    expect(withUnknownProperties).toBe(base);
    expect(createRequestFingerprint(
      [{ ...gatewayRecord, utr: gatewayRecord.utr.toLowerCase() }],
      [bankCredit],
    )).not.toBe(base);
    expect(createRequestFingerprint(
      [gatewayRecord, { ...gatewayRecord }],
      [bankCredit],
    )).not.toBe(base);

    const secondCredit: BankCredit = { ...bankCredit, creditId: 'B002' };
    expect(createRequestFingerprint(
      [gatewayRecord],
      [bankCredit, secondCredit],
    )).not.toBe(createRequestFingerprint(
      [gatewayRecord],
      [secondCredit, bankCredit],
    ));
  });

  it('commits all work in order on one connection and preserves raw duplicates', async () => {
    const { connection, events, execute } = createTransactionHarness();

    const result = await reconcileAndPersist(
      [gatewayRecord, { ...gatewayRecord }],
      [bankCredit],
      'request-001',
    );

    expect(result).toEqual({
      runId: '101',
      report: [
        {
          utr: 'UTR001',
          settlementIds: ['S001'],
          bankCreditIds: ['B001'],
          expectedAmountPaise: 10000,
          actualAmountPaise: 10000,
          differencePaise: 0,
          status: 'MATCHED',
        },
      ],
    });
    expect(events).toEqual([
      'acquire',
      'begin',
      'create-run',
      'read-run-id',
      'insert-gateway',
      'insert-bank',
      'insert-results',
      'complete-run',
      'commit',
      'release',
    ]);
    expect(poolMocks.getConnection).toHaveBeenCalledTimes(1);
    expect(connection.rollback).not.toHaveBeenCalled();

    const gatewayCall = execute.mock.calls.find(([sql]) =>
      sql.includes('INSERT INTO gateway_records'),
    );
    expect(gatewayCall?.[1]).toHaveLength(12);
    expect(gatewayCall?.[1]?.slice(0, 6)).toEqual(
      gatewayCall?.[1]?.slice(6, 12),
    );
  });

  it('rolls back an insert failure, releases the connection, and preserves the error', async () => {
    const insertError = new Error('bank insert failed');
    const { connection, events } = createTransactionHarness({
      operation: 'insert-bank',
      error: insertError,
    });

    await expect(
      reconcileAndPersist(
        [gatewayRecord],
        [bankCredit],
        'request-002',
      ),
    ).rejects.toBe(insertError);

    expect(events).toEqual([
      'acquire',
      'begin',
      'create-run',
      'read-run-id',
      'insert-gateway',
      'insert-bank',
      'rollback',
      'release',
    ]);
    expect(connection.commit).not.toHaveBeenCalled();
  });

  it('preserves the insert error when rollback also fails', async () => {
    const insertError = new Error('result insert failed');
    const rollbackError = new Error('rollback failed');
    const { connection } = createTransactionHarness(
      { operation: 'insert-results', error: insertError },
      rollbackError,
    );

    await expect(
      reconcileAndPersist(
        [gatewayRecord],
        [bankCredit],
        'request-003',
      ),
    ).rejects.toBe(insertError);

    expect(connection.rollback).toHaveBeenCalledOnce();
    expect(connection.release).toHaveBeenCalledOnce();
  });

  it('rolls back and releases when beginning the transaction fails', async () => {
    const beginError = new Error('begin failed');
    const { connection, events } = createTransactionHarness({
      operation: 'begin',
      error: beginError,
    });

    await expect(
      reconcileAndPersist([gatewayRecord], [bankCredit], 'request-begin'),
    ).rejects.toBe(beginError);

    expect(events).toEqual(['acquire', 'begin', 'rollback', 'release']);
    expect(connection.commit).not.toHaveBeenCalled();
  });

  it('rolls back when the created run cannot be marked completed', async () => {
    const { connection } = createTransactionHarness(
      undefined,
      undefined,
      'complete-run',
    );

    await expect(
      reconcileAndPersist([gatewayRecord], [bankCredit], 'request-update'),
    ).rejects.toThrow('could not be marked COMPLETED');

    expect(connection.rollback).toHaveBeenCalledOnce();
    expect(connection.commit).not.toHaveBeenCalled();
  });

  it('handles connection acquisition failure without attempting release', async () => {
    const acquisitionError = new Error('pool exhausted');
    poolMocks.getConnection.mockRejectedValueOnce(acquisitionError);

    await expect(
      reconcileAndPersist(
        [gatewayRecord],
        [bankCredit],
        'request-004',
      ),
    ).rejects.toBe(acquisitionError);

    expect(poolMocks.getConnection).toHaveBeenCalledOnce();
  });

  it('validates and reconciles before acquiring a connection', async () => {
    await expect(
      reconcileAndPersist(
        [{ ...gatewayRecord, amountPaise: -1 }],
        [bankCredit],
        'request-005',
      ),
    ).rejects.toThrow('amountPaise: must be nonnegative');

    expect(poolMocks.getConnection).not.toHaveBeenCalled();
  });

  it('returns the stored report for an equivalent duplicate request', async () => {
    const duplicateError = Object.assign(new Error('duplicate key'), {
      code: 'ER_DUP_ENTRY',
      errno: 1062,
    });
    const { events } = createTransactionHarness({
      operation: 'create-run',
      error: duplicateError,
    });
    const fingerprint = createRequestFingerprint([gatewayRecord], [bankCredit]);
    queueRecoveryConnection(events, {
      id: '77',
      requestFingerprint: fingerprint,
      status: 'COMPLETED',
    });

    await expect(
      reconcileAndPersist(
        [gatewayRecord],
        [bankCredit],
        'duplicate-request',
      ),
    ).resolves.toEqual({
      runId: '77',
      report: [{
        utr: 'UTR001',
        settlementIds: ['S001'],
        bankCreditIds: ['B001'],
        expectedAmountPaise: 10000,
        actualAmountPaise: 10000,
        differencePaise: 0,
        status: 'MATCHED',
      }],
    });

    expect(events).toEqual([
      'acquire',
      'begin',
      'create-run',
      'rollback',
      'release',
      'recovery-acquire',
      'find-existing-run',
      'load-results',
      'recovery-release',
    ]);
  });

  it('rejects the same idempotency key with different input', async () => {
    const duplicateError = Object.assign(new Error('duplicate key'), {
      code: 'ER_DUP_ENTRY',
    });
    const { events } = createTransactionHarness({
      operation: 'create-run',
      error: duplicateError,
    });
    queueRecoveryConnection(events, {
      id: '78',
      requestFingerprint: 'f'.repeat(64),
      status: 'COMPLETED',
    });

    await expect(
      reconcileAndPersist(
        [gatewayRecord],
        [bankCredit],
        'conflicting-request',
      ),
    ).rejects.toBeInstanceOf(IdempotencyConflictError);

    expect(events).not.toContain('load-results');
  });

  it('rejects a legacy key whose original input cannot be verified', async () => {
    const duplicateError = Object.assign(new Error('duplicate key'), {
      code: 'ER_DUP_ENTRY',
    });
    const { events } = createTransactionHarness({
      operation: 'create-run',
      error: duplicateError,
    });
    queueRecoveryConnection(events, {
      id: '76',
      requestFingerprint: null,
      status: 'COMPLETED',
    });

    await expect(
      reconcileAndPersist(
        [gatewayRecord],
        [bankCredit],
        'legacy-request',
      ),
    ).rejects.toMatchObject({
      name: 'IdempotencyConflictError',
      retryable: false,
    });
  });

  it('returns a retryable error for a concurrent run that is not completed', async () => {
    const duplicateError = Object.assign(new Error('duplicate key'), {
      errno: 1062,
    });
    const { events } = createTransactionHarness({
      operation: 'create-run',
      error: duplicateError,
    });
    const fingerprint = createRequestFingerprint([gatewayRecord], [bankCredit]);
    queueRecoveryConnection(events, {
      id: '79',
      requestFingerprint: fingerprint,
      status: 'PROCESSING',
    });

    const promise = reconcileAndPersist(
      [gatewayRecord],
      [bankCredit],
      'concurrent-request',
    );

    await expect(promise).rejects.toBeInstanceOf(RetryableReconciliationError);
    await expect(promise).rejects.toMatchObject({ retryable: true });
  });

  it('treats a persisted failed run as a definitive non-retryable failure', async () => {
    const duplicateError = Object.assign(new Error('duplicate key'), {
      code: 'ER_DUP_ENTRY',
    });
    const { events } = createTransactionHarness({
      operation: 'create-run',
      error: duplicateError,
    });
    const fingerprint = createRequestFingerprint([gatewayRecord], [bankCredit]);
    queueRecoveryConnection(events, {
      id: '80',
      requestFingerprint: fingerprint,
      status: 'FAILED',
    });

    const promise = reconcileAndPersist(
      [gatewayRecord],
      [bankCredit],
      'failed-request',
    );

    await expect(promise).rejects.toBeInstanceOf(ReconciliationRunFailedError);
    await expect(promise).rejects.toMatchObject({ retryable: false });
  });

  it('returns a retryable error when duplicate recovery cannot acquire a connection', async () => {
    const duplicateError = Object.assign(new Error('duplicate key'), {
      code: 'ER_DUP_ENTRY',
    });
    createTransactionHarness({
      operation: 'create-run',
      error: duplicateError,
    });
    poolMocks.getConnection.mockRejectedValueOnce(new Error('pool unavailable'));

    const promise = reconcileAndPersist(
      [gatewayRecord],
      [bankCredit],
      'recovery-unavailable',
    );

    await expect(promise).rejects.toBeInstanceOf(RetryableReconciliationError);
    await expect(promise).rejects.toMatchObject({ retryable: true });
  });

  it('recovers a successful but uncertain commit through a fresh connection', async () => {
    const commitError = new Error('connection lost during commit');
    const { connection, events } = createTransactionHarness({
      operation: 'commit',
      error: commitError,
    });
    const fingerprint = createRequestFingerprint([gatewayRecord], [bankCredit]);
    queueRecoveryConnection(events, {
      id: '101',
      requestFingerprint: fingerprint,
      status: 'COMPLETED',
    });

    await expect(
      reconcileAndPersist(
        [gatewayRecord],
        [bankCredit],
        'request-006',
      ),
    ).resolves.toMatchObject({ runId: '101' });

    expect(events).toContain('recovery-acquire');
    expect(connection.rollback).toHaveBeenCalledOnce();
    expect(connection.release).toHaveBeenCalledOnce();
  });

  it('returns a retryable error when an uncertain commit cannot be established', async () => {
    const commitError = new Error('connection lost during commit');
    const { events } = createTransactionHarness({
      operation: 'commit',
      error: commitError,
    });
    queueRecoveryConnection(events, null);

    const promise = reconcileAndPersist(
      [gatewayRecord],
      [bankCredit],
      'uncertain-request',
    );

    await expect(promise).rejects.toBeInstanceOf(RetryableReconciliationError);
    await expect(promise).rejects.toMatchObject({ retryable: true });
  });
});
