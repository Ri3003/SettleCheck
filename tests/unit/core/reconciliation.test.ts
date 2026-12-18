import { describe, expect, it } from 'vitest';

import { reconcileSettlements } from '../../../src/core/index.js';

import type {
  SettlementSummary,
  BankCredit,
} from '../../../src/core/contracts.js';

const settlement: SettlementSummary = {
  settlementId: 'S001',
  utr: 'UTR101',
  expectedAmountPaise: 100000,
};

const credit: BankCredit = {
  creditId: 'B001',
  utr: 'UTR101',
  amountPaise: 100000,
};

describe('reconcileSettlements', () => {
  it('returns an empty report for empty inputs', () => {
    expect(reconcileSettlements([], [])).toEqual([]);
  });

  it('identifies matched settlements', () => {
    const result = reconcileSettlements(
      [settlement],
      [credit],
    );

    expect(result).toEqual([
      {
        utr: 'UTR101',
        settlementIds: ['S001'],
        bankCreditIds: ['B001'],
        expectedAmountPaise: 100000,
        actualAmountPaise: 100000,
        differencePaise: 0,
        status: 'MATCHED',
      },
    ]);
  });

  it('identifies mismatched amounts', () => {
    const result = reconcileSettlements(
      [settlement],
      [{ ...credit, amountPaise: 90000 }],
    );

    expect(result[0]?.status).toBe('MISMATCH');
    expect(result[0]?.differencePaise).toBe(-10000);
  });

  it('identifies missing bank credits', () => {
    const result = reconcileSettlements(
      [settlement],
      [],
    );

    expect(result[0]?.status).toBe('MISSING_CREDIT');
    expect(result[0]?.actualAmountPaise).toBeNull();
    expect(result[0]?.differencePaise).toBeNull();
  });

  it('identifies unexpected bank credits', () => {
    const result = reconcileSettlements([], [credit]);

    expect(result[0]?.status).toBe('UNEXPECTED_CREDIT');
    expect(result[0]?.expectedAmountPaise).toBeNull();
    expect(result[0]?.differencePaise).toBeNull();
  });

  it('identifies multiple credits as ambiguous', () => {
    const result = reconcileSettlements(
      [settlement],
      [
        { ...credit, amountPaise: 50000 },
        {
          ...credit,
          creditId: 'B002',
          amountPaise: 50000,
        },
      ],
    );

    expect(result[0]?.status).toBe('AMBIGUOUS');
    expect(result[0]?.bankCreditIds).toEqual([
      'B001',
      'B002',
    ]);
    expect(result[0]?.actualAmountPaise).toBeNull();
    expect(result[0]?.differencePaise).toBeNull();
  });

  it('identifies multiple settlements as ambiguous', () => {
    const result = reconcileSettlements(
      [
        settlement,
        { ...settlement, settlementId: 'S002' },
      ],
      [credit],
    );

    expect(result[0]?.status).toBe('AMBIGUOUS');
    expect(result[0]?.expectedAmountPaise).toBeNull();
    expect(result[0]?.differencePaise).toBeNull();
  });

  it('includes UTRs from both sources', () => {
    const result = reconcileSettlements(
      [settlement],
      [{ ...credit, utr: 'UTR999' }],
    );

    expect(result).toHaveLength(2);

    expect(
      result.find((entry) => entry.utr === 'UTR101')
        ?.status,
    ).toBe('MISSING_CREDIT');

    expect(
      result.find((entry) => entry.utr === 'UTR999')
        ?.status,
    ).toBe('UNEXPECTED_CREDIT');
  });

  it('rejects unsafe integer differences', () => {
    expect(() =>
      reconcileSettlements(
        [
          {
            ...settlement,
            expectedAmountPaise: -Number.MAX_SAFE_INTEGER,
          },
        ],
        [credit],
      ),
    ).toThrow('Difference overflow');
  });
});