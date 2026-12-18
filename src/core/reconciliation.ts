import type {
  SettlementSummary,
  BankCredit,
  ReconciliationReportEntry,
} from './contracts.js';

export function reconcileSettlements(
  settlements: SettlementSummary[],
  bankCredits: BankCredit[],
): ReconciliationReportEntry[] {
  const settlementMap =
    new Map<string, SettlementSummary[]>();

  const bankMap =
    new Map<string, BankCredit[]>();

  for (const settlement of settlements) {
    const existing = settlementMap.get(settlement.utr);

    if (existing === undefined) {
      settlementMap.set(settlement.utr, [settlement]);
    } else {
      existing.push(settlement);
    }
  }

  for (const credit of bankCredits) {
    const existing = bankMap.get(credit.utr);

    if (existing === undefined) {
      bankMap.set(credit.utr, [credit]);
    } else {
      existing.push(credit);
    }
  }

  const allUtrs = new Set([
    ...settlementMap.keys(),
    ...bankMap.keys(),
  ]);

  const report: ReconciliationReportEntry[] = [];

  for (const utr of allUtrs) {
    const expected = settlementMap.get(utr) ?? [];
    const actual = bankMap.get(utr) ?? [];

    const expectedAmountPaise =
      expected.length === 1
        ? (expected[0]?.expectedAmountPaise ?? null)
        : null;

    const actualAmountPaise =
      actual.length === 1
        ? (actual[0]?.amountPaise ?? null)
        : null;

    let status: ReconciliationReportEntry['status'];

    let differencePaise: number | null = null;

    if (expected.length > 1 || actual.length > 1) {
      status = 'AMBIGUOUS';
    } else if (expected.length === 0) {
      status = 'UNEXPECTED_CREDIT';
    } else if (actual.length === 0) {
      status = 'MISSING_CREDIT';
    } else {
      if (
        expectedAmountPaise === null ||
        actualAmountPaise === null
      ) {
        throw new Error(
          `Invalid reconciliation state for UTR: ${utr}`,
        );
      }

      differencePaise =
        actualAmountPaise - expectedAmountPaise;

      if (!Number.isSafeInteger(differencePaise)) {
        throw new Error(
          `Difference overflow for UTR: ${utr}`,
        );
      }

      status =
        differencePaise === 0
          ? 'MATCHED'
          : 'MISMATCH';
    }

    report.push({
      utr,
      settlementIds: expected.map(
        (settlement) => settlement.settlementId,
      ),
      bankCreditIds: actual.map(
        (credit) => credit.creditId,
      ),
      expectedAmountPaise,
      actualAmountPaise,
      differencePaise,
      status,
    });
  }

  return report;
}