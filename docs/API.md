# SettleCheck HTTP API

Build with `pnpm build`, configure the documented environment variables, and
start with `pnpm start`. Successful POST requests and equivalent idempotent
replays both return HTTP 200 with the stored run ID and report.

## Health

`GET /health`

This is a process liveness endpoint and does not query MySQL.

## Create or replay a reconciliation

`POST /api/reconciliations`

Headers:

- `Content-Type: application/json`
- `Idempotency-Key: postman-example-001`

Postman raw JSON body:

```json
{
  "gatewayRecords": [
    {
      "transactionLineId": "TXN-001",
      "settlementId": "SETTLEMENT-001",
      "utr": "UTR-001",
      "type": "PAYMENT",
      "amountPaise": 12500
    }
  ],
  "bankCredits": [
    {
      "creditId": "CREDIT-001",
      "utr": "UTR-001",
      "amountPaise": 12500
    }
  ]
}
```

Reuse the same header and body to retrieve the idempotent result. Reusing the
header with different validated input returns HTTP 409.

## Get a reconciliation

`GET /api/reconciliations/1`

The ID is the positive decimal `runId` returned by the POST endpoint.

## Status codes

- `200`: health, persisted reconciliation, or equivalent replay
- `400`: malformed JSON, missing header, invalid body, record, key, or run ID
- `404`: reconciliation run not found
- `409`: conflicting idempotency key or terminal failed run
- `503`: outcome is processing or temporarily uncertain; retry as directed
- `500`: unexpected internal failure; sensitive details are not returned
