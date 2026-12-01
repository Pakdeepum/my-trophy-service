/**
 * Error codes returned in API error bodies and TCP error payloads.
 */
export const apiErrorCodes = {
  notFound: 'NOT_FOUND',
  invalidGpx: 'INVALID_GPX',
  invalidPayload: 'INVALID_PAYLOAD',
  invalidFile: 'INVALID_FILE',
  serviceUnavailable: 'SERVICE_UNAVAILABLE',
  timeout: 'TIMEOUT',
  upstream: 'UPSTREAM_ERROR',
  terrainUnavailable: 'TERRAIN_UNAVAILABLE',
  buildingsUnavailable: 'BUILDINGS_UNAVAILABLE',
  roadsUnavailable: 'ROADS_UNAVAILABLE',
  waterwaysUnavailable: 'WATERWAYS_UNAVAILABLE',
  landCoverUnavailable: 'LANDCOVER_UNAVAILABLE',
  tooManyColors: 'TOO_MANY_COLORS',
  invalidPlateText: 'INVALID_PLATE_TEXT',
  tooManyTriangles: 'TOO_MANY_TRIANGLES',
  modelFailed: 'MODEL_FAILED',
  storageUnavailable: 'STORAGE_UNAVAILABLE',
  modelExpired: 'MODEL_EXPIRED',
} as const;

export type ApiErrorCode = (typeof apiErrorCodes)[keyof typeof apiErrorCodes];

/**
 * Error object a TCP service throws (as RpcException) and the gateway receives.
 */
export interface RpcErrorPayload {
  code: ApiErrorCode;
  message: string;
  details?: Record<string, unknown>;
}

/**
 * Body of every HTTP error response from the gateway.
 */
export interface ApiErrorBody {
  statusCode: number;
  code?: ApiErrorCode;
  message: string;
  details?: Record<string, unknown>;
}
