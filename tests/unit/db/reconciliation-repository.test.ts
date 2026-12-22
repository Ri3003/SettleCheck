import { describe, expect, it, vi } from 'vitest';

import {
  createReconciliationRun,
  findReconciliationRunById,
  findReconciliationRunByIdempotencyKey,
  getReconciliationResults,
  insertBankCredits,
  insertGatewayRecords,
  insertReconciliationResults,
  updateReconciliationRunStatus,
} from '../../../src/db/reconciliation-repository.js';

import type { RepositoryConnection } from '../../../src/db/reconciliation-repository.js';

import type {
  GatewayRecord,
  ReconciliationReportEntry,
} from '../../../src/core/contracts.js';

function mockConnection() {
  const execute = vi.fn();

  return {
    connection: { execute } as unknown as RepositoryConnection,
    execute,
  };
}

describe('reconciliation repository', () => {
  it('creates a processing run and returns its BIGINT ID as a string', async () => {
    const { connection, execute } = mockConnection();
    execute
      .mockResolvedValueOnce([{ affectedRows: 1 }, []])
      .mockResolvedValueOnce([
        [{ id: '9007199254740992' }],
        [],
      ]);

    await expect(
      createReconciliationRun(connection, 'request-001', 'a'.repeat(64)),
    ).resolves.toBe('9007199254740992');

    expect(execute).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining("VALUES (?, ?, 'PROCESSING')"),
      ['request-001', 'a'.repeat(64)],
    );
    expect(execute).toHaveBeenNthCalledWith(
      2,
      'SELECT CAST(LAST_INSERT_ID() AS CHAR) AS id',
    );
  });

  it('updates a run using parameterized values and its run ID', async () => {
    const { connection, execute } = mockConnection();
    execute.mockResolvedValueOnce([{ affectedRows: 1 }, []]);

    await expect(
      updateReconciliationRunStatus(connection, '42', 'COMPLETED'),
    ).resolves.toBe(true);

    expect(execute).toHaveBeenCalledWith(expect.any(String), [
      'COMPLETED',
      'COMPLETED',
      '42',
    ]);
  });

  it('chunks gateway inserts and preserves duplicate raw records', async () => {
    const { connection, execute } = mockConnection();
    execute.mockResolvedValue([{ affectedRows: 1 }, []]);
    const record: GatewayRecord = {
      transactionLineId: 'T001',
      settlementId: 'S001',
      utr: 'UTR001',
      type: 'PAYMENT',
      amountPaise: 12345,
    };

    await insertGatewayRecords(
      connection,
      '7',
      [record, { ...record }, { ...record, transactionLineId: 'T002' }],
      2,
    );

    expect(execute).toHaveBeenCalledTimes(2);
    expect(execute.mock.calls[0]?.[1]).toEqual([
      '7',
      'T001',
      'S001',
      'UTR001',
      'PAYMENT',
      '12345',
      '7',
      'T001',
      'S001',
      'UTR001',
      'PAYMENT',
      '12345',
    ]);
  });

  it('does not issue SQL for an empty batch', async () => {
    const { connection, execute } = mockConnection();

    await insertBankCredits(connection, '1', []);

    expect(execute).not.toHaveBeenCalled();
  });

  it('serializes result arrays and preserves nullable and signed amounts', async () => {
    const { connection, execute } = mockConnection();
    execute.mockResolvedValue([{ affectedRows: 1 }, []]);
    const result: ReconciliationReportEntry = {
      utr: 'CaseSensitiveUTR',
      settlementIds: ['S001'],
      bankCreditIds: [],
      expectedAmountPaise: -500,
      actualAmountPaise: null,
      differencePaise: null,
      status: 'MISSING_CREDIT',
    };

    await insertReconciliationResults(connection, '9', [result]);

    expect(execute).toHaveBeenCalledWith(expect.any(String), [
      '9',
      'CaseSensitiveUTR',
      '["S001"]',
      '[]',
      '-500',
      null,
      null,
      'MISSING_CREDIT',
    ]);
  });

  it('rejects invalid chunk sizes and unsafe monetary values', async () => {
    const { connection, execute } = mockConnection();
    const unsafeRecord: GatewayRecord = {
      transactionLineId: 'T001',
      settlementId: 'S001',
      utr: 'UTR001',
      type: 'PAYMENT',
      amountPaise: Number.MAX_SAFE_INTEGER + 1,
    };

    await expect(
      insertGatewayRecords(connection, '1', [], 0),
    ).rejects.toThrow('chunkSize must be a positive safe integer');
    await expect(
      insertGatewayRecords(connection, '1', [unsafeRecord]),
    ).rejects.toThrow('amountPaise must be a safe integer');
    expect(execute).not.toHaveBeenCalled();
  });

  it('loads a run by idempotency key without converting its BIGINT ID', async () => {
    const { connection, execute } = mockConnection();
    execute.mockResolvedValueOnce([[
      {
        id: '9007199254740992',
        requestFingerprint: 'a'.repeat(64),
        status: 'COMPLETED',
      },
    ], []]);

    await expect(
      findReconciliationRunByIdempotencyKey(connection, 'request-001'),
    ).resolves.toEqual({
      id: '9007199254740992',
      requestFingerprint: 'a'.repeat(64),
      status: 'COMPLETED',
    });
    expect(execute).toHaveBeenCalledWith(expect.any(String), ['request-001']);
  });

  it('loads a run by its BIGINT ID without numeric conversion', async () => {
    const { connection, execute } = mockConnection();
    execute.mockResolvedValueOnce([[
      {
        id: '9007199254740992',
        requestFingerprint: 'b'.repeat(64),
        status: 'COMPLETED',
      },
    ], []]);

    await expect(
      findReconciliationRunById(connection, '9007199254740992'),
    ).resolves.toEqual({
      id: '9007199254740992',
      requestFingerprint: 'b'.repeat(64),
      status: 'COMPLETED',
    });
    expect(execute).toHaveBeenCalledWith(expect.any(String), [
      '9007199254740992',
    ]);
  });

  it('maps persisted JSON, nullable values, and BIGINT amount strings', async () => {
    const { connection, execute } = mockConnection();
    execute.mockResolvedValueOnce([[
      {
        utr: 'UTR001',
        settlementIds: '["S001"]',
        bankCreditIds: [],
        expectedAmountPaise: '-500',
        actualAmountPaise: null,
        differencePaise: null,
        status: 'MISSING_CREDIT',
      },
    ], []]);

    await expect(
      getReconciliationResults(connection, '42'),
    ).resolves.toEqual([{
      utr: 'UTR001',
      settlementIds: ['S001'],
      bankCreditIds: [],
      expectedAmountPaise: -500,
      actualAmountPaise: null,
      differencePaise: null,
      status: 'MISSING_CREDIT',
    }]);
  });

  it('rejects an unsafe persisted BIGINT amount instead of losing precision', async () => {
    const { connection, execute } = mockConnection();
    execute.mockResolvedValueOnce([[
      {
        utr: 'UTR001',
        settlementIds: '[]',
        bankCreditIds: '[]',
        expectedAmountPaise: '9007199254740992',
        actualAmountPaise: null,
        differencePaise: null,
        status: 'AMBIGUOUS',
      },
    ], []]);

    await expect(
      getReconciliationResults(connection, '42'),
    ).rejects.toThrow('unsafe expectedAmountPaise');
  });

  it('rejects a negative persisted actual amount', async () => {
    const { connection, execute } = mockConnection();
    execute.mockResolvedValueOnce([[
      {
        utr: 'UTR001',
        settlementIds: '[]',
        bankCreditIds: '["B001"]',
        expectedAmountPaise: null,
        actualAmountPaise: '-1',
        differencePaise: null,
        status: 'UNEXPECTED_CREDIT',
      },
    ], []]);

    await expect(
      getReconciliationResults(connection, '42'),
    ).rejects.toThrow('negative actualAmountPaise');
  });

  it('rejects malformed JSON and invalid persisted identifier arrays', async () => {
    const malformed = mockConnection();
    malformed.execute.mockResolvedValueOnce([[
      {
        utr: 'UTR001',
        settlementIds: 'not-json',
        bankCreditIds: '[]',
        expectedAmountPaise: null,
        actualAmountPaise: null,
        differencePaise: null,
        status: 'AMBIGUOUS',
      },
    ], []]);

    await expect(
      getReconciliationResults(malformed.connection, '42'),
    ).rejects.toThrow('invalid JSON for settlementIds');

    const duplicate = mockConnection();
    duplicate.execute.mockResolvedValueOnce([[
      {
        utr: 'UTR001',
        settlementIds: '["S001","S001"]',
        bankCreditIds: '[]',
        expectedAmountPaise: null,
        actualAmountPaise: null,
        differencePaise: null,
        status: 'AMBIGUOUS',
      },
    ], []]);

    await expect(
      getReconciliationResults(duplicate.connection, '42'),
    ).rejects.toThrow('invalid settlementIds array');
  });

  it('rejects invalid persisted UTRs and identifiers', async () => {
    const invalidUtr = mockConnection();
    invalidUtr.execute.mockResolvedValueOnce([[
      {
        utr: ' UTR001',
        settlementIds: '[]',
        bankCreditIds: '[]',
        expectedAmountPaise: null,
        actualAmountPaise: null,
        differencePaise: null,
        status: 'AMBIGUOUS',
      },
    ], []]);

    await expect(
      getReconciliationResults(invalidUtr.connection, '42'),
    ).rejects.toThrow('invalid utr');

    const invalidIdentifier = mockConnection();
    invalidIdentifier.execute.mockResolvedValueOnce([[
      {
        utr: 'UTR001',
        settlementIds: '[" "]',
        bankCreditIds: '[]',
        expectedAmountPaise: null,
        actualAmountPaise: null,
        differencePaise: null,
        status: 'AMBIGUOUS',
      },
    ], []]);

    await expect(
      getReconciliationResults(invalidIdentifier.connection, '42'),
    ).rejects.toThrow('invalid settlementIds array');
  });
});
