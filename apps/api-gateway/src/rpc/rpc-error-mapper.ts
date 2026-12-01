import { HttpException, HttpStatus } from '@nestjs/common';
import { TimeoutError } from 'rxjs';
import { IsErrnoCode, IsRpcErrorPayload } from '@app/common';
import {
  apiErrorCodes,
  type ApiErrorBody,
  type ApiErrorCode,
} from '@app/contracts';

const statusByCode: Partial<Record<ApiErrorCode, number>> = {
  [apiErrorCodes.notFound]: HttpStatus.NOT_FOUND,
  [apiErrorCodes.invalidGpx]: HttpStatus.UNPROCESSABLE_ENTITY,
  [apiErrorCodes.invalidPayload]: HttpStatus.BAD_REQUEST,
  [apiErrorCodes.invalidFile]: HttpStatus.BAD_REQUEST,
  [apiErrorCodes.terrainUnavailable]: HttpStatus.BAD_GATEWAY,
  [apiErrorCodes.buildingsUnavailable]: HttpStatus.BAD_GATEWAY,
  [apiErrorCodes.roadsUnavailable]: HttpStatus.BAD_GATEWAY,
  [apiErrorCodes.waterwaysUnavailable]: HttpStatus.BAD_GATEWAY,
  [apiErrorCodes.landCoverUnavailable]: HttpStatus.BAD_GATEWAY,
  [apiErrorCodes.tooManyColors]: HttpStatus.BAD_REQUEST,
  [apiErrorCodes.invalidPlateText]: HttpStatus.BAD_REQUEST,
  [apiErrorCodes.tooManyTriangles]: HttpStatus.UNPROCESSABLE_ENTITY,
  [apiErrorCodes.modelFailed]: HttpStatus.INTERNAL_SERVER_ERROR,
  [apiErrorCodes.storageUnavailable]: HttpStatus.SERVICE_UNAVAILABLE,
  [apiErrorCodes.modelExpired]: HttpStatus.GONE,
};

/**
 * Build an HttpException with the shared API error body.
 */
export function CreateApiError(
  statusCode: number,
  code: ApiErrorCode | undefined,
  message: string,
  details?: Record<string, unknown>,
): HttpException {
  const body: ApiErrorBody = { statusCode, message };

  if (code) {
    body.code = code;
  }

  if (details) {
    body.details = details;
  }

  return new HttpException(body, statusCode);
}

/**
 * Map an error from a TCP call to an HTTP error:
 * - RpcErrorPayload: by code (404, 422, 400; unknown codes 502)
 * - rxjs timeout: 504 TIMEOUT
 * - connection refused/reset: 503 SERVICE_UNAVAILABLE
 * - Nest internal error reply (`{ status: 'error' }`): 502 UPSTREAM_ERROR
 * - anything else: 500
 */
export function MapRpcError(error: unknown): HttpException {
  if (error instanceof HttpException) {
    return error;
  }

  if (error instanceof TimeoutError) {
    return CreateApiError(
      HttpStatus.GATEWAY_TIMEOUT,
      apiErrorCodes.timeout,
      'Upstream service timed out',
    );
  }

  if (IsRpcErrorPayload(error)) {
    const statusCode = statusByCode[error.code] ?? HttpStatus.BAD_GATEWAY;

    return CreateApiError(statusCode, error.code, error.message, error.details);
  }

  if (IsErrnoCode(error, 'ECONNREFUSED') || IsErrnoCode(error, 'ECONNRESET')) {
    return CreateApiError(
      HttpStatus.SERVICE_UNAVAILABLE,
      apiErrorCodes.serviceUnavailable,
      'Upstream service unavailable',
    );
  }

  if (
    typeof error === 'object' &&
    error !== null &&
    (error as { status?: unknown }).status === 'error'
  ) {
    return CreateApiError(
      HttpStatus.BAD_GATEWAY,
      apiErrorCodes.upstream,
      'Upstream service error',
    );
  }

  return CreateApiError(
    HttpStatus.INTERNAL_SERVER_ERROR,
    undefined,
    'Internal server error',
  );
}
