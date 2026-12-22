import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createApp } from '../../../src/http/app.js';
import { ValidationError } from '../../../src/core/validation.js';

import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import type { ReconciliationApiDependencies } from '../../../src/http/app.js';

const persisted = {
  runId: '42',
  report: [{
    utr: 'UTR001',
    settlementIds: ['S001'],
    bankCreditIds: ['B001'],
    expectedAmountPaise: 10_000,
    actualAmountPaise: 10_000,
    differencePaise: 0,
    status: 'MATCHED' as const,
  }],
};

describe('SettleCheck HTTP API', () => {
  let server: Server;
  let baseUrl: string;
  let reconcileAndPersist: ReturnType<typeof vi.fn<
    ReconciliationApiDependencies['reconcileAndPersist']
  >>;
  let getPersistedReconciliation: ReturnType<typeof vi.fn<
    ReconciliationApiDependencies['getPersistedReconciliation']
  >>;

  beforeEach(async () => {
    reconcileAndPersist = vi.fn();
    getPersistedReconciliation = vi.fn();
    const app = createApp({
      reconcileAndPersist,
      getPersistedReconciliation,
    });

    server = await new Promise<Server>((resolve) => {
      const listeningServer = app.listen(0, '127.0.0.1', () => {
        resolve(listeningServer);
      });
    });
    const address = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterEach(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error === undefined) resolve();
        else reject(error);
      });
    });
  });

  it('reports process health without invoking persistence', async () => {
    const response = await fetch(`${baseUrl}/health`);

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ status: 'ok' });
    expect(reconcileAndPersist).not.toHaveBeenCalled();
  });

  it('creates a reconciliation through the service', async () => {
    reconcileAndPersist.mockResolvedValueOnce(persisted);
    const body = {
      gatewayRecords: [{ transactionLineId: 'T001' }],
      bankCredits: [{ creditId: 'B001' }],
    };
    const response = await fetch(`${baseUrl}/api/reconciliations`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': 'request-001',
      },
      body: JSON.stringify(body),
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual(persisted);
    expect(reconcileAndPersist).toHaveBeenCalledWith(
      body.gatewayRecords,
      body.bankCredits,
      'request-001',
    );
  });

  it('requires the idempotency header and input arrays', async () => {
    const missingHeader = await fetch(`${baseUrl}/api/reconciliations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ gatewayRecords: [], bankCredits: [] }),
    });
    expect(missingHeader.status).toBe(400);

    const invalidBody = await fetch(`${baseUrl}/api/reconciliations`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': 'request-002',
      },
      body: JSON.stringify({ gatewayRecords: 'invalid', bankCredits: [] }),
    });
    expect(invalidBody.status).toBe(400);
    expect(reconcileAndPersist).not.toHaveBeenCalled();
  });

  it('rejects malformed JSON through centralized error handling', async () => {
    const response = await fetch(`${baseUrl}/api/reconciliations`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': 'request-json',
      },
      body: '{',
    });
    const body = await response.json() as { error: { message: string } };

    expect(response.status).toBe(400);
    expect(body.error.message).toBe('Malformed JSON request body');
    expect(reconcileAndPersist).not.toHaveBeenCalled();
  });

  it('maps record validation failures to HTTP 400', async () => {
    reconcileAndPersist.mockRejectedValueOnce(
      new ValidationError('amountPaise', 'must be nonnegative'),
    );
    const response = await fetch(`${baseUrl}/api/reconciliations`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': 'request-003',
      },
      body: JSON.stringify({ gatewayRecords: [{}], bankCredits: [] }),
    });

    expect(response.status).toBe(400);
  });

  it('maps idempotency conflicts and retryable outcomes', async () => {
    reconcileAndPersist.mockRejectedValueOnce(Object.assign(
      new Error('different input'),
      { name: 'IdempotencyConflictError', retryable: false },
    ));
    const conflict = await fetch(`${baseUrl}/api/reconciliations`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': 'request-004',
      },
      body: JSON.stringify({ gatewayRecords: [], bankCredits: [] }),
    });
    expect(conflict.status).toBe(409);

    reconcileAndPersist.mockRejectedValueOnce(Object.assign(
      new Error('try later'),
      { name: 'RetryableReconciliationError', retryable: true },
    ));
    const retryable = await fetch(`${baseUrl}/api/reconciliations`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': 'request-005',
      },
      body: JSON.stringify({ gatewayRecords: [], bankCredits: [] }),
    });
    expect(retryable.status).toBe(503);
    expect(retryable.headers.get('retry-after')).toBe('1');
  });

  it('loads a persisted reconciliation by run ID', async () => {
    getPersistedReconciliation.mockResolvedValueOnce(persisted);
    const response = await fetch(`${baseUrl}/api/reconciliations/42`);

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual(persisted);
    expect(getPersistedReconciliation).toHaveBeenCalledWith('42');
  });

  it('maps missing runs to HTTP 404', async () => {
    getPersistedReconciliation.mockRejectedValueOnce(Object.assign(
      new Error('not found'),
      { name: 'ReconciliationNotFoundError', retryable: false },
    ));
    const response = await fetch(`${baseUrl}/api/reconciliations/999`);

    expect(response.status).toBe(404);
  });

  it('does not expose unexpected internal errors', async () => {
    getPersistedReconciliation.mockRejectedValueOnce(
      new Error('database credentials appeared here'),
    );
    const response = await fetch(`${baseUrl}/api/reconciliations/42`);
    const body = await response.json() as { error: { message: string } };

    expect(response.status).toBe(500);
    expect(body.error.message).toBe('Internal server error');
  });
});
