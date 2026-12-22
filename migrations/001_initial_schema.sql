CREATE TABLE reconciliation_runs (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  idempotency_key VARCHAR(255) NOT NULL,
  status ENUM('PROCESSING', 'COMPLETED', 'FAILED') NOT NULL,
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6)
    ON UPDATE CURRENT_TIMESTAMP(6),
  completed_at TIMESTAMP(6) NULL DEFAULT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_reconciliation_runs_idempotency_key (idempotency_key),
  CONSTRAINT chk_reconciliation_runs_idempotency_key
    CHECK (idempotency_key <> '' AND idempotency_key = TRIM(idempotency_key))
) ENGINE = InnoDB
  DEFAULT CHARACTER SET = utf8mb4
  COLLATE = utf8mb4_0900_bin;

CREATE TABLE gateway_records (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  reconciliation_run_id BIGINT UNSIGNED NOT NULL,
  transaction_line_id VARCHAR(255) NOT NULL,
  settlement_id VARCHAR(255) NOT NULL,
  utr VARCHAR(255) NOT NULL,
  transaction_type ENUM('PAYMENT', 'REFUND', 'FEE') NOT NULL,
  amount_paise BIGINT NOT NULL,
  PRIMARY KEY (id),
  KEY idx_gateway_records_run_utr (reconciliation_run_id, utr),
  CONSTRAINT fk_gateway_records_run
    FOREIGN KEY (reconciliation_run_id)
    REFERENCES reconciliation_runs (id)
    ON UPDATE RESTRICT
    ON DELETE RESTRICT,
  CONSTRAINT chk_gateway_records_transaction_line_id
    CHECK (
      transaction_line_id <> ''
      AND transaction_line_id = TRIM(transaction_line_id)
    ),
  CONSTRAINT chk_gateway_records_settlement_id
    CHECK (settlement_id <> '' AND settlement_id = TRIM(settlement_id)),
  CONSTRAINT chk_gateway_records_utr
    CHECK (utr <> '' AND utr = TRIM(utr)),
  CONSTRAINT chk_gateway_records_amount_paise
    CHECK (amount_paise BETWEEN 0 AND 9007199254740991)
) ENGINE = InnoDB
  DEFAULT CHARACTER SET = utf8mb4
  COLLATE = utf8mb4_0900_bin;

CREATE TABLE bank_credits (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  reconciliation_run_id BIGINT UNSIGNED NOT NULL,
  credit_id VARCHAR(255) NOT NULL,
  utr VARCHAR(255) NOT NULL,
  amount_paise BIGINT NOT NULL,
  PRIMARY KEY (id),
  KEY idx_bank_credits_run_utr (reconciliation_run_id, utr),
  CONSTRAINT fk_bank_credits_run
    FOREIGN KEY (reconciliation_run_id)
    REFERENCES reconciliation_runs (id)
    ON UPDATE RESTRICT
    ON DELETE RESTRICT,
  CONSTRAINT chk_bank_credits_credit_id
    CHECK (credit_id <> '' AND credit_id = TRIM(credit_id)),
  CONSTRAINT chk_bank_credits_utr
    CHECK (utr <> '' AND utr = TRIM(utr)),
  CONSTRAINT chk_bank_credits_amount_paise
    CHECK (amount_paise BETWEEN 0 AND 9007199254740991)
) ENGINE = InnoDB
  DEFAULT CHARACTER SET = utf8mb4
  COLLATE = utf8mb4_0900_bin;

CREATE TABLE reconciliation_results (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  reconciliation_run_id BIGINT UNSIGNED NOT NULL,
  utr VARCHAR(255) NOT NULL,
  settlement_ids JSON NOT NULL,
  bank_credit_ids JSON NOT NULL,
  expected_amount_paise BIGINT NULL,
  actual_amount_paise BIGINT NULL,
  difference_paise BIGINT NULL,
  status ENUM(
    'MATCHED',
    'MISMATCH',
    'MISSING_CREDIT',
    'UNEXPECTED_CREDIT',
    'AMBIGUOUS'
  ) NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_reconciliation_results_run_utr (reconciliation_run_id, utr),
  CONSTRAINT fk_reconciliation_results_run
    FOREIGN KEY (reconciliation_run_id)
    REFERENCES reconciliation_runs (id)
    ON UPDATE RESTRICT
    ON DELETE RESTRICT,
  CONSTRAINT chk_reconciliation_results_utr
    CHECK (utr <> '' AND utr = TRIM(utr)),
  CONSTRAINT chk_reconciliation_results_settlement_ids
    CHECK (JSON_TYPE(settlement_ids) = 'ARRAY'),
  CONSTRAINT chk_reconciliation_results_bank_credit_ids
    CHECK (JSON_TYPE(bank_credit_ids) = 'ARRAY'),
  CONSTRAINT chk_reconciliation_results_expected_amount
    CHECK (
      expected_amount_paise IS NULL
      OR expected_amount_paise BETWEEN -9007199254740991 AND 9007199254740991
    ),
  CONSTRAINT chk_reconciliation_results_actual_amount
    CHECK (
      actual_amount_paise IS NULL
      OR actual_amount_paise BETWEEN 0 AND 9007199254740991
    ),
  CONSTRAINT chk_reconciliation_results_difference
    CHECK (
      difference_paise IS NULL
      OR difference_paise BETWEEN -9007199254740991 AND 9007199254740991
    )
) ENGINE = InnoDB
  DEFAULT CHARACTER SET = utf8mb4
  COLLATE = utf8mb4_0900_bin;
