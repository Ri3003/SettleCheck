import { describe, expect, it } from 'vitest';

import {
  runReconciliation,
  ValidationError,
  DuplicateConflictError,
} from '../../../src/core/index.js';

import type {
  GatewayRecord,
  BankCredit,
} from '../../../src/core/contracts.js';

const payment: GatewayRecord = {
  transactionLineId: 'T001',
  settlementId: 'S001',
  utr: 'UTR101',
  type: 'PAYMENT',
  amountPaise: 100000,
};

const credit: BankCredit = {
  creditId: 'B001',
  utr: 'UTR101',
  amountPaise: 77000,
};

describe('runReconciliation', () => {
  it('runs the complete reconciliation pipeline', () => {
    const refund: GatewayRecord = {
      ...payment,
      transactionLineId: 'T002',
      type: 'REFUND',
      amountPaise: 20000,
    };

    const fee: GatewayRecord = {
      ...payment,
      transactionLineId: 'T003',
      type: 'FEE',
      amountPaise: 3000,
    };

    const result = runReconciliation(
      [payment, refund, fee, { ...payment }],
      [credit, { ...credit }],
    );

    expect(result).toEqual([
      {
        utr: 'UTR101',
        settlementIds: ['S001'],
        bankCreditIds: ['B001'],
        expectedAmountPaise: 77000,
        actualAmountPaise: 77000,
        differencePaise: 0,
        status: 'MATCHED',
      },
    ]);
  });

  it('detects mismatched amounts', () => {
    const result = runReconciliation(
      [payment],
      [credit],
    );

    expect(result[0]?.status).toBe('MISMATCH');
    expect(result[0]?.differencePaise).toBe(-23000);
  });

  it('rejects invalid input', () => {
    expect(() =>
      runReconciliation(
        [{ ...payment, amountPaise: -500 }],
        [credit],
      ),
    ).toThrow(ValidationError);
  });

  it('rejects conflicting duplicates', () => {
    expect(() =>
      runReconciliation(
        [payment, { ...payment, amountPaise: 200000 }],
        [credit],
      ),
    ).toThrow(DuplicateConflictError);
  });

  it('handles empty inputs', () => {
    expect(runReconciliation([], [])).toEqual([]);
  });
});