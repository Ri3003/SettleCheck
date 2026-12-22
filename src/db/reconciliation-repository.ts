import type {
  BankCredit,
  GatewayRecord,
  ReconciliationReportEntry,
  ReconciliationStatus,
} from '../core/contracts.js';

import { RECONCILIATION_STATUSES } from '../core/contracts.js';

export const DEFAULT_INSERT_CHUNK_SIZE = 500;

export type ReconciliationRunId = string;

export interface RepositoryConnection {
  execute(
    sql: string,
    values?: readonly unknown[],
  ): Promise<[unknown, unknown]>;
}

export type ReconciliationRunStatus =
  | 'PROCESSING'
  | 'COMPLETED'
  | 'FAILED';

export interface PersistedReconciliationRun {
  id: ReconciliationRunId;
  requestFingerprint: string | null;
  status: ReconciliationRunStatus;
}

const MIN_SAFE_INTEGER = BigInt(Number.MIN_SAFE_INTEGER);
const MAX_SAFE_INTEGER = BigInt(Number.MAX_SAFE_INTEGER);

function assertRunId(runId: ReconciliationRunId): void {
  if (!/^[1-9]\d*$/.test(runId)) {
    throw new TypeError('reconciliationRunId must be a positive decimal string');
  }
}

function assertRequestFingerprint(requestFingerprint: string): void {
  if (!/^[0-9a-f]{64}$/.test(requestFingerprint)) {
    throw new TypeError('requestFingerprint must be a lowercase SHA-256 digest');
  }
}

function assertChunkSize(chunkSize: number): void {
  if (!Number.isSafeInteger(chunkSize) || chunkSize <= 0) {
    throw new RangeError('chunkSize must be a positive safe integer');
  }
}

function amountParameter(
  amountPaise: number,
  field: string,
  allowNegative: boolean,
): string {
  if (!Number.isSafeInteger(amountPaise)) {
    throw new RangeError(`${field} must be a safe integer`);
  }

  if (!allowNegative && amountPaise < 0) {
    throw new RangeError(`${field} must be nonnegative`);
  }

  return String(amountPaise);
}

function nullableAmountParameter(
  amountPaise: number | null,
  field: string,
  allowNegative: boolean,
): string | null {
  return amountPaise === null
    ? null
    : amountParameter(amountPaise, field, allowNegative);
}

function chunks<T>(records: readonly T[], chunkSize: number): T[][] {
  const result: T[][] = [];

  for (let index = 0; index < records.length; index += chunkSize) {
    result.push(records.slice(index, index + chunkSize));
  }

  return result;
}

function objectField(row: unknown, field: string): unknown {
  if (typeof row !== 'object' || row === null) {
    throw new TypeError('MySQL returned a non-object row');
  }

  return (row as Record<string, unknown>)[field];
}

function requiredStringField(row: unknown, field: string): string {
  const value = objectField(row, field);

  if (typeof value !== 'string') {
    throw new TypeError(`MySQL returned an invalid ${field}`);
  }

  return value;
}

function identifierField(row: unknown, field: string): string {
  const value = requiredStringField(row, field);

  if (value.length === 0 || value.trim() !== value) {
    throw new TypeError(`MySQL returned an invalid ${field}`);
  }

  return value;
}

function nullableAmountField(
  row: unknown,
  field: string,
  allowNegative: boolean,
): number | null {
  const value = objectField(row, field);

  if (value === null) {
    return null;
  }

  let integer: bigint;

  if (typeof value === 'bigint') {
    integer = value;
  } else if (typeof value === 'number' && Number.isSafeInteger(value)) {
    integer = BigInt(value);
  } else if (typeof value === 'string' && /^-?\d+$/.test(value)) {
    integer = BigInt(value);
  } else {
    throw new TypeError(`MySQL returned an invalid ${field}`);
  }

  if (integer < MIN_SAFE_INTEGER || integer > MAX_SAFE_INTEGER) {
    throw new RangeError(`MySQL returned an unsafe ${field}`);
  }

  if (!allowNegative && integer < 0n) {
    throw new RangeError(`MySQL returned a negative ${field}`);
  }

  return Number(integer);
}

function stringArrayField(row: unknown, field: string): string[] {
  const value = objectField(row, field);
  let parsed: unknown = value;

  if (typeof value === 'string') {
    try {
      parsed = JSON.parse(value) as unknown;
    } catch {
      throw new TypeError(`MySQL returned invalid JSON for ${field}`);
    }
  }

  if (
    !Array.isArray(parsed)
    || !parsed.every(
      (item) => typeof item === 'string'
        && item.length > 0
        && item.trim() === item,
    )
    || new Set(parsed).size !== parsed.length
  ) {
    throw new TypeError(`MySQL returned an invalid ${field} array`);
  }

  return parsed;
}

function reconciliationStatusField(row: unknown): ReconciliationStatus {
  const status = objectField(row, 'status');

  if (
    typeof status !== 'string'
    || !RECONCILIATION_STATUSES.some((candidate) => candidate === status)
  ) {
    throw new TypeError('MySQL returned an invalid reconciliation status');
  }

  return status as ReconciliationStatus;
}

export async function createReconciliationRun(
  connection: RepositoryConnection,
  idempotencyKey: string,
  requestFingerprint: string,
): Promise<ReconciliationRunId> {
  assertRequestFingerprint(requestFingerprint);

  await connection.execute(
    `INSERT INTO reconciliation_runs (
       idempotency_key,
       request_fingerprint,
       status
     ) VALUES (?, ?, 'PROCESSING')`,
    [idempotencyKey, requestFingerprint],
  );

  const [rows] = await connection.execute(
    'SELECT CAST(LAST_INSERT_ID() AS CHAR) AS id',
  );
  const firstRow = Array.isArray(rows) ? rows[0] : undefined;
  const runId =
    typeof firstRow === 'object' && firstRow !== null
      ? (firstRow as { id?: unknown }).id
      : undefined;

  if (typeof runId !== 'string') {
    throw new Error('MySQL did not return the created reconciliation run ID');
  }

  assertRunId(runId);
  return runId;
}

export async function findReconciliationRunByIdempotencyKey(
  connection: RepositoryConnection,
  idempotencyKey: string,
): Promise<PersistedReconciliationRun | null> {
  const [rows] = await connection.execute(
    `SELECT
       CAST(id AS CHAR) AS id,
       request_fingerprint AS requestFingerprint,
       status
     FROM reconciliation_runs
     WHERE idempotency_key = ?
     LIMIT 1`,
    [idempotencyKey],
  );

  if (!Array.isArray(rows) || rows.length === 0) {
    return null;
  }

  const row = rows[0];
  const id = requiredStringField(row, 'id');
  const requestFingerprint = objectField(row, 'requestFingerprint');
  const status = requiredStringField(row, 'status');

  assertRunId(id);

  if (requestFingerprint !== null && typeof requestFingerprint !== 'string') {
    throw new TypeError('MySQL returned an invalid request fingerprint');
  }

  if (requestFingerprint !== null) {
    assertRequestFingerprint(requestFingerprint);
  }

  if (status !== 'PROCESSING' && status !== 'COMPLETED' && status !== 'FAILED') {
    throw new TypeError('MySQL returned an invalid reconciliation run status');
  }

  return { id, requestFingerprint, status };
}

export async function findReconciliationRunById(
  connection: RepositoryConnection,
  runId: ReconciliationRunId,
): Promise<PersistedReconciliationRun | null> {
  assertRunId(runId);

  const [rows] = await connection.execute(
    `SELECT
       CAST(id AS CHAR) AS id,
       request_fingerprint AS requestFingerprint,
       status
     FROM reconciliation_runs
     WHERE id = ?
     LIMIT 1`,
    [runId],
  );

  if (!Array.isArray(rows) || rows.length === 0) {
    return null;
  }

  const row = rows[0];
  const id = requiredStringField(row, 'id');
  const requestFingerprint = objectField(row, 'requestFingerprint');
  const status = requiredStringField(row, 'status');

  assertRunId(id);

  if (requestFingerprint !== null && typeof requestFingerprint !== 'string') {
    throw new TypeError('MySQL returned an invalid request fingerprint');
  }

  if (requestFingerprint !== null) {
    assertRequestFingerprint(requestFingerprint);
  }

  if (status !== 'PROCESSING' && status !== 'COMPLETED' && status !== 'FAILED') {
    throw new TypeError('MySQL returned an invalid reconciliation run status');
  }

  return { id, requestFingerprint, status };
}

export async function getReconciliationResults(
  connection: RepositoryConnection,
  runId: ReconciliationRunId,
): Promise<ReconciliationReportEntry[]> {
  assertRunId(runId);

  const [rows] = await connection.execute(
    `SELECT
       utr,
       settlement_ids AS settlementIds,
       bank_credit_ids AS bankCreditIds,
       expected_amount_paise AS expectedAmountPaise,
       actual_amount_paise AS actualAmountPaise,
       difference_paise AS differencePaise,
       status
     FROM reconciliation_results
     WHERE reconciliation_run_id = ?
     ORDER BY id`,
    [runId],
  );

  if (!Array.isArray(rows)) {
    throw new TypeError('MySQL returned invalid reconciliation result rows');
  }

  return rows.map((row) => ({
    utr: identifierField(row, 'utr'),
    settlementIds: stringArrayField(row, 'settlementIds'),
    bankCreditIds: stringArrayField(row, 'bankCreditIds'),
    expectedAmountPaise: nullableAmountField(
      row,
      'expectedAmountPaise',
      true,
    ),
    actualAmountPaise: nullableAmountField(
      row,
      'actualAmountPaise',
      false,
    ),
    differencePaise: nullableAmountField(row, 'differencePaise', true),
    status: reconciliationStatusField(row),
  }));
}

export async function updateReconciliationRunStatus(
  connection: RepositoryConnection,
  runId: ReconciliationRunId,
  status: ReconciliationRunStatus,
): Promise<boolean> {
  assertRunId(runId);

  const [result] = await connection.execute(
    `UPDATE reconciliation_runs
     SET status = ?,
         completed_at = CASE
           WHEN ? = 'PROCESSING' THEN NULL
           ELSE CURRENT_TIMESTAMP(6)
         END
     WHERE id = ?`,
    [status, status, runId],
  );

  const affectedRows =
    typeof result === 'object' && result !== null
      ? (result as { affectedRows?: unknown }).affectedRows
      : undefined;

  return affectedRows === 1;
}

export async function insertGatewayRecords(
  connection: RepositoryConnection,
  runId: ReconciliationRunId,
  records: readonly GatewayRecord[],
  chunkSize = DEFAULT_INSERT_CHUNK_SIZE,
): Promise<void> {
  assertRunId(runId);
  assertChunkSize(chunkSize);

  for (const chunk of chunks(records, chunkSize)) {
    const placeholders = chunk.map(() => '(?, ?, ?, ?, ?, ?)').join(', ');
    const parameters = chunk.flatMap((record) => [
      runId,
      record.transactionLineId,
      record.settlementId,
      record.utr,
      record.type,
      amountParameter(record.amountPaise, 'amountPaise', false),
    ]);

    await connection.execute(
      `INSERT INTO gateway_records (
         reconciliation_run_id,
         transaction_line_id,
         settlement_id,
         utr,
         transaction_type,
         amount_paise
       ) VALUES ${placeholders}`,
      parameters,
    );
  }
}

export async function insertBankCredits(
  connection: RepositoryConnection,
  runId: ReconciliationRunId,
  credits: readonly BankCredit[],
  chunkSize = DEFAULT_INSERT_CHUNK_SIZE,
): Promise<void> {
  assertRunId(runId);
  assertChunkSize(chunkSize);

  for (const chunk of chunks(credits, chunkSize)) {
    const placeholders = chunk.map(() => '(?, ?, ?, ?)').join(', ');
    const parameters = chunk.flatMap((credit) => [
      runId,
      credit.creditId,
      credit.utr,
      amountParameter(credit.amountPaise, 'amountPaise', false),
    ]);

    await connection.execute(
      `INSERT INTO bank_credits (
         reconciliation_run_id,
         credit_id,
         utr,
         amount_paise
       ) VALUES ${placeholders}`,
      parameters,
    );
  }
}

export async function insertReconciliationResults(
  connection: RepositoryConnection,
  runId: ReconciliationRunId,
  results: readonly ReconciliationReportEntry[],
  chunkSize = DEFAULT_INSERT_CHUNK_SIZE,
): Promise<void> {
  assertRunId(runId);
  assertChunkSize(chunkSize);

  for (const chunk of chunks(results, chunkSize)) {
    const placeholders = chunk
      .map(() => '(?, ?, ?, ?, ?, ?, ?, ?)')
      .join(', ');
    const parameters = chunk.flatMap((result) => [
      runId,
      result.utr,
      JSON.stringify(result.settlementIds),
      JSON.stringify(result.bankCreditIds),
      nullableAmountParameter(
        result.expectedAmountPaise,
        'expectedAmountPaise',
        true,
      ),
      nullableAmountParameter(
        result.actualAmountPaise,
        'actualAmountPaise',
        false,
      ),
      nullableAmountParameter(
        result.differencePaise,
        'differencePaise',
        true,
      ),
      result.status,
    ]);

    await connection.execute(
      `INSERT INTO reconciliation_results (
         reconciliation_run_id,
         utr,
         settlement_ids,
         bank_credit_ids,
         expected_amount_paise,
         actual_amount_paise,
         difference_paise,
         status
       ) VALUES ${placeholders}`,
      parameters,
    );
  }
}
