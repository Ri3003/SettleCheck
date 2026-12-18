/*
    engine.ts insaan run karega (single function)  woh baaki sab internally run karega (hidden)
    orchestration — coordinating multiple functions to complete a larger business operation.
*/

import {
  validateGatewayRecord,
  validateBankCredit,
} from './validation.js';

import {
  deduplicateGatewayRecords,
  deduplicateBankCredits,
} from './deduplication.js';

import { aggregateSettlements } from './aggregation.js';

import { reconcileSettlements } from './reconciliation.js';

import type {
  ReconciliationReportEntry,
} from './contracts.js';

export function runReconciliation(
  gatewayRecords: unknown[],
  bankCredits: unknown[],
): ReconciliationReportEntry[] {

  // Step 1: Validation
  const validGatewayRecords =
    gatewayRecords.map(validateGatewayRecord);

  const validBankCredits =
    bankCredits.map(validateBankCredit);

  // Step 2: Deduplication
  const uniqueGatewayRecords =
    deduplicateGatewayRecords(validGatewayRecords);

  const uniqueBankCredits =
    deduplicateBankCredits(validBankCredits);

  // Step 3: Aggregation
  const settlements =
    aggregateSettlements(uniqueGatewayRecords);

  // Step 4: Reconciliation
  return reconcileSettlements(
    settlements,
    uniqueBankCredits,
  );
}