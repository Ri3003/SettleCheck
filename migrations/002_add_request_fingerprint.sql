ALTER TABLE reconciliation_runs
  ADD COLUMN request_fingerprint CHAR(64)
    CHARACTER SET ascii
    COLLATE ascii_bin
    NULL
    AFTER idempotency_key,
  ADD CONSTRAINT chk_reconciliation_runs_request_fingerprint
    CHECK (
      request_fingerprint IS NULL
      OR request_fingerprint REGEXP '^[0-9a-f]{64}$'
    );
