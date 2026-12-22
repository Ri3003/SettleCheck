import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type {
  BankCredit,
  GatewayRecord,
} from '../../src/core/contracts.js';
import type * as ReconciliationService from '../../src/services/reconciliation-service.js';

const enabled = process.env.RUN_DB_INTEGRATION === 'true';
const describeIntegration = enabled ? describe : describe.skip;
const keyPrefix = `integration-${process.pid}-${Date.now()}-`;

interface IntegrationConnection {
  execute(
    sql: string,
    values?: readonly unknown[],
  ): Promise<[unknown, unknown]>;
  beginTransaction(): Promise<void>;
  commit(): Promise<void>;
  rollback(): Promise<void>;
  release(): void;
}

interface IntegrationPool {
  execute(
    sql: string,
    values?: readonly unknown[],
  ): Promise<[unknown, unknown]>;
  getConnection(): Promise<IntegrationConnection>;
  end(): Promise<void>;
}

describeIntegration('MySQL persistence integration', () => {
  let service: typeof ReconciliationService;
  let pool: IntegrationPool;

  const gatewayRecord: GatewayRecord = {
    transactionLineId: 'T001',
    settlementId: 'S001',
    utr: 'UTR001',
    type: 'PAYMENT',
    amountPaise: 10_000,
  };
  const bankCredit: BankCredit = {
    creditId: 'B001',
    utr: 'UTR001',
    amountPaise: 10_000,
  };

  beforeAll(async () => {
    const testDatabase = process.env.TEST_DB_NAME;

    if (
      testDatabase === undefined
      || !/(^|_)test($|_)/i.test(testDatabase)
      || testDatabase === process.env.DB_NAME
    ) {
      throw new Error(
        'TEST_DB_NAME must identify a dedicated test schema distinct from DB_NAME',
      );
    }

    for (const name of ['TEST_DB_HOST', 'TEST_DB_USER', 'TEST_DB_PASSWORD']) {
      if (!process.env[name]) {
        throw new Error(`${name} is required for database integration tests`);
      }
    }

    process.env.DB_HOST = process.env.TEST_DB_HOST;
    process.env.DB_PORT = process.env.TEST_DB_PORT ?? '3306';
    process.env.DB_USER = process.env.TEST_DB_USER;
    process.env.DB_PASSWORD = process.env.TEST_DB_PASSWORD;
    process.env.DB_NAME = testDatabase;
    process.env.NODE_ENV = 'development';
    process.env.DB_ALLOW_PUBLIC_KEY_RETRIEVAL =
      process.env.TEST_DB_ALLOW_PUBLIC_KEY_RETRIEVAL ?? 'false';

    const config = await import('../../src/config/db.js');
    service = await import('../../src/services/reconciliation-service.js');
    pool = config.pool as unknown as IntegrationPool;

    const [tables] = await pool.execute(
      `SELECT table_name AS tableName
       FROM information_schema.tables
       WHERE table_schema = DATABASE()
         AND table_name IN (
           'reconciliation_runs',
           'gateway_records',
           'bank_credits',
           'reconciliation_results'
         )`,
    );
    const [fingerprint] = await pool.execute(
      `SELECT column_name AS columnName
       FROM information_schema.columns
       WHERE table_schema = DATABASE()
         AND table_name = 'reconciliation_runs'
         AND column_name = 'request_fingerprint'`,
    );

    if (!Array.isArray(tables) || tables.length !== 4) {
      throw new Error('The dedicated test schema does not contain migration 001');
    }
    if (!Array.isArray(fingerprint) || fingerprint.length !== 1) {
      throw new Error('The dedicated test schema does not contain migration 002');
    }
  });

  afterAll(async () => {
    if (pool === undefined) return;

    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      for (const table of [
        'reconciliation_results',
        'bank_credits',
        'gateway_records',
      ]) {
        await connection.execute(
          `DELETE child FROM ${table} child
           INNER JOIN reconciliation_runs run
             ON run.id = child.reconciliation_run_id
           WHERE run.idempotency_key LIKE ?`,
          [`${keyPrefix}%`],
        );
      }
      await connection.execute(
        'DELETE FROM reconciliation_runs WHERE idempotency_key LIKE ?',
        [`${keyPrefix}%`],
      );
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
      await pool.end();
    }
  });

  it('persists a completed run and its report atomically', async () => {
    const result = await service.reconcileAndPersist(
      [gatewayRecord],
      [bankCredit],
      `${keyPrefix}persist`,
    );
    const loaded = await service.getPersistedReconciliation(result.runId);

    expect(loaded).toEqual(result);
  });

  it('rolls back all writes after a database constraint failure', async () => {
    const key = `${keyPrefix}rollback`;
    const oversizedRecord = {
      ...gatewayRecord,
      transactionLineId: 'T'.repeat(256),
    };

    await expect(
      service.reconcileAndPersist([oversizedRecord], [bankCredit], key),
    ).rejects.toBeDefined();

    const [rows] = await pool.execute(
      'SELECT id FROM reconciliation_runs WHERE idempotency_key = ?',
      [key],
    );
    expect(rows).toEqual([]);
  });

  it('returns the original run for an equivalent idempotent replay', async () => {
    const key = `${keyPrefix}replay`;
    const first = await service.reconcileAndPersist(
      [gatewayRecord],
      [bankCredit],
      key,
    );
    const second = await service.reconcileAndPersist(
      [{ ...gatewayRecord }],
      [{ ...bankCredit }],
      key,
    );

    expect(second).toEqual(first);
    await expect(
      service.reconcileAndPersist(
        [{ ...gatewayRecord, amountPaise: 10_001 }],
        [bankCredit],
        key,
      ),
    ).rejects.toBeInstanceOf(service.IdempotencyConflictError);
  });

  it('arbitrates concurrent requests through the unique key', async () => {
    const key = `${keyPrefix}concurrent`;
    const [first, second] = await Promise.all([
      service.reconcileAndPersist([gatewayRecord], [bankCredit], key),
      service.reconcileAndPersist([gatewayRecord], [bankCredit], key),
    ]);

    expect(second).toEqual(first);
    const [rows] = await pool.execute(
      'SELECT COUNT(*) AS count FROM reconciliation_runs WHERE idempotency_key = ?',
      [key],
    );
    expect(Array.isArray(rows) && rows[0]).toMatchObject({ count: 1 });
  });
});
