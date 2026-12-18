import type {
  GatewayRecord,
  SettlementSummary,
} from './contracts.js';

export function aggregateSettlements(
  records: GatewayRecord[],
): SettlementSummary[] {
  const settlements = new Map<string, SettlementSummary>();

  for (const record of records) {
    const key = record.settlementId;

    const existing = settlements.get(key);

    const signedAmount =
      record.type === 'PAYMENT'
        ? record.amountPaise
        : -record.amountPaise;

    if (existing === undefined) {
      settlements.set(key, {
        settlementId: key,
        utr: record.utr,
        expectedAmountPaise: signedAmount,
      });
    } else {
      if (existing.utr !== record.utr) {
        throw new Error(
          `Inconsistent UTR for settlement: ${key}`,
        );
      }

      const total =
        existing.expectedAmountPaise + signedAmount;

      if (!Number.isSafeInteger(total)) {
        throw new Error(
          `Amount overflow for settlement: ${key}`,
        );
      }

      existing.expectedAmountPaise = total;
    }
  }

  return Array.from(settlements.values());
}