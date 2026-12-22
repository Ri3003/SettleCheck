import express from 'express';

import { ValidationError } from '../core/validation.js';

import type { NextFunction, Request, Response } from 'express';
import type { PersistedReconciliation } from '../services/reconciliation-service.js';

export interface ReconciliationApiDependencies {
  reconcileAndPersist(
    gatewayRecords: unknown[],
    bankCredits: unknown[],
    idempotencyKey: unknown,
  ): Promise<PersistedReconciliation>;
  getPersistedReconciliation(runId: unknown): Promise<PersistedReconciliation>;
}

class RequestValidationError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'RequestValidationError';
  }
}

function requestBody(input: unknown): {
  gatewayRecords: unknown[];
  bankCredits: unknown[];
} {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new RequestValidationError('Request body must be a JSON object');
  }

  const body = input as Record<string, unknown>;

  if (!Array.isArray(body.gatewayRecords)) {
    throw new RequestValidationError('gatewayRecords must be an array');
  }

  if (!Array.isArray(body.bankCredits)) {
    throw new RequestValidationError('bankCredits must be an array');
  }

  return {
    gatewayRecords: body.gatewayRecords,
    bankCredits: body.bankCredits,
  };
}

function errorStatus(error: unknown): number {
  if (
    error instanceof RequestValidationError
    || error instanceof ValidationError
    || error instanceof TypeError
    || error instanceof RangeError
  ) {
    return 400;
  }

  if (error instanceof SyntaxError && 'status' in error && error.status === 400) {
    return 400;
  }

  if (error instanceof Error) {
    if (error.name === 'ReconciliationNotFoundError') return 404;
    if (
      error.name === 'IdempotencyConflictError'
      || error.name === 'ReconciliationRunFailedError'
    ) {
      return 409;
    }
    if (error.name === 'RetryableReconciliationError') return 503;
  }

  return 500;
}

function publicErrorMessage(error: unknown, status: number): string {
  if (status === 500 || !(error instanceof Error)) {
    return 'Internal server error';
  }

  if (error instanceof SyntaxError && 'status' in error && error.status === 400) {
    return 'Malformed JSON request body';
  }

  return error.message;
}

export function createApp(dependencies: ReconciliationApiDependencies) {
  const app = express();

  app.disable('x-powered-by');
  app.use(express.json());

  app.get('/health', (_request, response) => {
    response.status(200).json({ status: 'ok' });
  });

  app.post(
    '/api/reconciliations',
    async (request: Request, response: Response, next: NextFunction) => {
      try {
        const idempotencyKey = request.header('Idempotency-Key');

        if (idempotencyKey === undefined) {
          throw new RequestValidationError(
            'Idempotency-Key header is required',
          );
        }

        const body = requestBody(request.body);
        const result = await dependencies.reconcileAndPersist(
          body.gatewayRecords,
          body.bankCredits,
          idempotencyKey,
        );

        response.status(200).json(result);
      } catch (error) {
        next(error);
      }
    },
  );

  app.get(
    '/api/reconciliations/:id',
    async (request: Request, response: Response, next: NextFunction) => {
      try {
        const result = await dependencies.getPersistedReconciliation(
          request.params.id,
        );
        response.status(200).json(result);
      } catch (error) {
        next(error);
      }
    },
  );

  app.use(
    (error: unknown, _request: Request, response: Response, _next: NextFunction) => {
      void _next;
      const status = errorStatus(error);

      if (status === 503) {
        response.setHeader('Retry-After', '1');
      }

      response.status(status).json({
        error: {
          code: error instanceof Error ? error.name : 'Error',
          message: publicErrorMessage(error, status),
        },
      });
    },
  );

  return app;
}
