import { RpcException } from '@nestjs/microservices';
import {
  apiErrorCodes,
  type ApiErrorCode,
  type RpcErrorPayload,
} from '@app/contracts';

const knownCodes: readonly string[] = Object.values(apiErrorCodes);

/**
 * Build an RpcException a TCP service throws. Nest sends the payload object
 * to the gateway as-is, so the gateway receives `{ code, message, details }`.
 */
export function CreateRpcError(
  code: ApiErrorCode,
  message: string,
  details?: Record<string, unknown>,
): RpcException {
  const payload: RpcErrorPayload = details
    ? { code, message, details }
    : { code, message };

  return new RpcException(payload);
}

/**
 * True when a value received from a TCP service is an `RpcErrorPayload`.
 */
export function IsRpcErrorPayload(value: unknown): value is RpcErrorPayload {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  const candidate = value as { code?: unknown; message?: unknown };

  return (
    typeof candidate.code === 'string' &&
    knownCodes.includes(candidate.code) &&
    typeof candidate.message === 'string'
  );
}
