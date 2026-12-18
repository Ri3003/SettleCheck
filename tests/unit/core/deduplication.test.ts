import { describe, expect, it } from 'vitest';

import {
  DuplicateConflictError,
  deduplicateGatewayRecords,
  deduplicateBankCredits,
} from '../../../src/core/index.js';

import type {
  GatewayRecord,
  BankCredit,
} from '../../../src/core/contracts.js';

const record: GatewayRecord = {
  transactionLineId: 'T001',
  settlementId: 'S001',
  utr: 'UTR101',
  type: 'PAYMENT',
  amountPaise: 100000,
};

const credit: BankCredit = {
  creditId: 'B001',
  utr: 'UTR101',
  amountPaise: 100000,
};

/* describe('deduplicateGatewayRecords', () => {
  it('removes identical duplicate records', () => {
    // Arrange - set up obj test data mocks preconditons
    const input = [record, { ...record }];

    // Act - call the single methods
    const result = deduplicateGatewayRecords(input);

    // Assert - check return values, state changes , exceptions
    expect(result).toHaveLength(1);
    expect(result).toEqual([record]);
  });
}); */

describe('deduplicateGatewayRecords', () => {
  it('returns an empty array for empty input', () => {
    expect(deduplicateGatewayRecords([])).toEqual([]);
  });

  it('retains different transaction IDs', () => {
    const second = {
      ...record,
      transactionLineId: 'T002',
    };

    expect(
      deduplicateGatewayRecords([record, second]),
    ).toEqual([record, second]);
  });

  it('removes identical duplicate records', () => {
    const result = deduplicateGatewayRecords([
      record,
      { ...record },
    ]);

    expect(result).toEqual([record]);
  });

  it('rejects conflicting amounts', () => {
    const conflicting = {
      ...record,
      amountPaise: 200000,
    };

    expect(() =>
      deduplicateGatewayRecords([record, conflicting]),
    ).toThrow(DuplicateConflictError);
  });

  it('rejects conflicting UTRs', () => {
    const conflicting = {
      ...record,
      utr: 'UTR999',
    };

    expect(() =>
      deduplicateGatewayRecords([record, conflicting]),
    ).toThrow(DuplicateConflictError);
  });

  it('rejects conflicting settlement IDs', () => {
    const conflicting = {
      ...record,
      settlementId: 'S002',
    };

    expect(() =>
      deduplicateGatewayRecords([record, conflicting]),
    ).toThrow(DuplicateConflictError);
  });

  it('rejects conflicting transaction types', () => {
    const conflicting: GatewayRecord = {
      ...record,
      type: 'REFUND',
    };

    expect(() =>
      deduplicateGatewayRecords([record, conflicting]),
    ).toThrow(DuplicateConflictError);
  });
});

describe('deduplicateBankCredits', () => {
  it('returns an empty array for empty input', () => {
    expect(deduplicateBankCredits([])).toEqual([]);
  });

  it('removes identical bank credits', () => {
    expect(
      deduplicateBankCredits([credit, { ...credit }]),
    ).toEqual([credit]);
  });

  it('retains distinct credit IDs with the same UTR', () => {
    const second = {
      ...credit,
      creditId: 'B002',
    };

    expect(
      deduplicateBankCredits([credit, second]),
    ).toEqual([credit, second]);
  });

  it('rejects conflicting credit amounts', () => {
    const conflicting = {
      ...credit,
      amountPaise: 200000,
    };

    expect(() =>
      deduplicateBankCredits([credit, conflicting]),
    ).toThrow(DuplicateConflictError);
  });

  it('rejects conflicting credit UTRs', () => {
    const conflicting = {
      ...credit,
      utr: 'UTR999',
    };

    expect(() =>
      deduplicateBankCredits([credit, conflicting]),
    ).toThrow(DuplicateConflictError);
  });
});