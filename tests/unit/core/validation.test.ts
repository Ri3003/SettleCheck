import { describe, expect, it } from 'vitest';

import {
  ValidationError,
  validateBankCredit,
  validateGatewayRecord,
} from '../../../src/core/index.js';

const validGatewayRecord = {
  transactionLineId: 'line-001',
  settlementId: 'settlement-001',
  utr: 'UTR001',
  type: 'PAYMENT',
  amountPaise: 12_345,
};

const validBankCredit = {
  creditId: 'credit-001',
  utr: 'UTR001',
  amountPaise: 12_345,
};

describe('validateGatewayRecord', () => {
  it.each(['PAYMENT', 'REFUND', 'FEE'] as const)(
    'accepts a valid %s record and copies only defined fields',
    (type) => {
      const input = { ...validGatewayRecord, type, ignored: 'value' };

      expect(validateGatewayRecord(input)).toEqual({
        ...validGatewayRecord,
        type,
      });
    },
  );

  it.each(['transactionLineId', 'settlementId', 'utr'] as const)(
    'rejects a missing %s',
    (field) => {
      const input = { ...validGatewayRecord, [field]: undefined };

      expect(() => validateGatewayRecord(input)).toThrow(
        new ValidationError(field, 'is required and must be a string'),
      );
    },
  );

  it('rejects identifiers with surrounding whitespace without normalizing them', () => {
    expect(() =>
      validateGatewayRecord({ ...validGatewayRecord, utr: ' UTR001' }),
    ).toThrow(/utr: must not have leading or trailing whitespace/u);
  });

  it('rejects an unsupported transaction type', () => {
    expect(() =>
      validateGatewayRecord({ ...validGatewayRecord, type: 'CHARGEBACK' }),
    ).toThrow(/type: must be one of PAYMENT, REFUND, FEE/u);
  });

  it.each([
    { label: 'negative', amountPaise: -1, reason: 'must be nonnegative' },
    {
      label: 'fractional',
      amountPaise: 10.5,
      reason: 'must be a safe integer amount in paise',
    },
    {
      label: 'unsafe',
      amountPaise: Number.MAX_SAFE_INTEGER + 1,
      reason: 'must be a safe integer amount in paise',
    },
  ])('rejects a $label amount', ({ amountPaise, reason }) => {
    expect(() =>
      validateGatewayRecord({ ...validGatewayRecord, amountPaise }),
    ).toThrow(`amountPaise: ${reason}`);
  });

  it('allows an amount of zero', () => {
    expect(
      validateGatewayRecord({ ...validGatewayRecord, amountPaise: 0 }),
    ).toMatchObject({ amountPaise: 0 });
  });

  it.each([null, [], 'record'])('rejects a non-object input: %j', (input) => {
    expect(() => validateGatewayRecord(input)).toThrow(
      /gatewayRecord: must be a non-null object and not an array/u,
    );
  });

  it('does not coerce an amount string', () => {
    expect(() =>
      validateGatewayRecord({ ...validGatewayRecord, amountPaise: '12345' }),
    ).toThrow(/amountPaise: must be a number/u);
  });
});

describe('validateBankCredit', () => {
  it('accepts a valid record and copies only defined fields', () => {
    const input = { ...validBankCredit, ignored: 'value' };

    expect(validateBankCredit(input)).toEqual(validBankCredit);
  });

  it.each(['creditId', 'utr'] as const)('rejects a missing %s', (field) => {
    const input = { ...validBankCredit, [field]: undefined };

    expect(() => validateBankCredit(input)).toThrow(
      new ValidationError(field, 'is required and must be a string'),
    );
  });

  it('rejects an empty identifier', () => {
    expect(() =>
      validateBankCredit({ ...validBankCredit, creditId: '' }),
    ).toThrow(/creditId: must be a nonempty string/u);
  });

  it.each([
    { label: 'negative', amountPaise: -1, reason: 'must be nonnegative' },
    {
      label: 'fractional',
      amountPaise: 10.5,
      reason: 'must be a safe integer amount in paise',
    },
    {
      label: 'unsafe',
      amountPaise: Number.MAX_SAFE_INTEGER + 1,
      reason: 'must be a safe integer amount in paise',
    },
  ])('rejects a $label amount', ({ amountPaise, reason }) => {
    expect(() =>
      validateBankCredit({ ...validBankCredit, amountPaise }),
    ).toThrow(`amountPaise: ${reason}`);
  });

  it('allows an amount of zero', () => {
    expect(
      validateBankCredit({ ...validBankCredit, amountPaise: 0 }),
    ).toMatchObject({ amountPaise: 0 });
  });

  it.each([null, [], 123])('rejects a non-object input: %j', (input) => {
    expect(() => validateBankCredit(input)).toThrow(
      /bankCredit: must be a non-null object and not an array/u,
    );
  });
});

