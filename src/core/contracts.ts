export const TRANSACTION_TYPES = ['PAYMENT', 'REFUND', 'FEE'] as const;

export type TransactionType = (typeof TRANSACTION_TYPES)[number];

export const RECONCILIATION_STATUSES = [
  'MATCHED',
  'MISMATCH',
  'MISSING_CREDIT',
  'UNEXPECTED_CREDIT',
  'AMBIGUOUS',
] as const;

export type ReconciliationStatus = (typeof RECONCILIATION_STATUSES)[number];

export interface GatewayRecord {
  transactionLineId: string;
  settlementId: string;
  utr: string;
  type: TransactionType;
  amountPaise: number;
}

export interface BankCredit {
  creditId: string;
  utr: string;
  amountPaise: number;
}

export interface ReconciliationReportEntry {
  utr: string;
  settlementIds: string[];
  bankCreditIds: string[];
  expectedAmountPaise: number | null;
  actualAmountPaise: number | null;
  differencePaise: number | null;
  status: ReconciliationStatus;
}

export interface SettlementSummary {
  settlementId: string;
  utr: string;
  expectedAmountPaise: number;
}