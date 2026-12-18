import { describe, expect, it } from 'vitest';

import { aggregateSettlements } from '../../../src/core/index.js';

import type { GatewayRecord } from '../../../src/core/contracts.js';

const payment: GatewayRecord = {
  transactionLineId: 'T001',
  settlementId: 'S001',
  utr: 'UTR101',
  type: 'PAYMENT',
  amountPaise: 100000,
};

describe('aggregateSettlements', () => {
  it('returns an empty array for empty input', () => {
    expect(aggregateSettlements([])).toEqual([]);
  });

  it('aggregates a single payment', () => {
    expect(aggregateSettlements([payment])).toEqual([
      {
        settlementId: 'S001',
        utr: 'UTR101',
        expectedAmountPaise: 100000,
      },
    ]);
  });

  it('adds payments within the same settlement', () => {
    const second: GatewayRecord = {
      ...payment,
      transactionLineId: 'T002',
      amountPaise: 50000,
    };

    const result = aggregateSettlements([payment, second]);

    expect(result[0]?.expectedAmountPaise).toBe(150000);
  });

  it('subtracts refunds and fees', () => {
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

    const result = aggregateSettlements([
      payment,
      refund,
      fee,
    ]);

    expect(result[0]?.expectedAmountPaise).toBe(77000);
  });

  it('keeps different settlements separate', () => {
    const second: GatewayRecord = {
      ...payment,
      transactionLineId: 'T002',
      settlementId: 'S002',
      utr: 'UTR102',
    };

    expect(
      aggregateSettlements([payment, second]),
    ).toEqual([
      {
        settlementId: 'S001',
        utr: 'UTR101',
        expectedAmountPaise: 100000,
      },
      {
        settlementId: 'S002',
        utr: 'UTR102',
        expectedAmountPaise: 100000,
      },
    ]);
  });

  it('rejects inconsistent UTRs', () => {
    const conflicting: GatewayRecord = {
      ...payment,
      transactionLineId: 'T002',
      utr: 'UTR999',
    };

    expect(() =>
      aggregateSettlements([payment, conflicting]),
    ).toThrow('Inconsistent UTR');
  });

  it('rejects unsafe integer totals', () => {
    const largePayment: GatewayRecord = {
      ...payment,
      transactionLineId: 'T002',
      amountPaise: Number.MAX_SAFE_INTEGER,
    };

    expect(() =>
      aggregateSettlements([payment, largePayment]),
    ).toThrow('Amount overflow');
  });

  it('supports negative settlement totals', () => {
    const refund: GatewayRecord = {
      ...payment,
      transactionLineId: 'T002',
      type: 'REFUND',
      amountPaise: 150000,
    };

    const result = aggregateSettlements([payment, refund]);

    expect(result[0]?.expectedAmountPaise).toBe(-50000);
  });
});