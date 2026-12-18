/*
  Manually calculate the expected output
  Validation
  All records are valid.4 gateway records, 1 bank credit


  Deduplication
  The second T001 is removed.3 gateway records, 1 bank credit


  Aggregation
  ₹1,000 − ₹200 − ₹30Expected amount: ₹770


  Reconciliation
  ₹770 expected = ₹770 receivedMATCHED · Difference ₹0
*/

export {
  RECONCILIATION_STATUSES,
  TRANSACTION_TYPES,
  type BankCredit,
  type GatewayRecord,
  type ReconciliationReportEntry,
  type ReconciliationStatus,
  type TransactionType,
} from './contracts.js';

export {
  validateBankCredit,
  validateGatewayRecord,
  ValidationError,
} from './validation.js';

export {
  DuplicateConflictError,
  deduplicateGatewayRecords,
  deduplicateBankCredits,
} from './deduplication.js';

export { aggregateSettlements } from './aggregation.js';

export {
  reconcileSettlements
} from './reconciliation.js'

export { runReconciliation } from './engine.js';