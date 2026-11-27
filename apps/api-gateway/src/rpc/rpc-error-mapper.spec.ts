import { NotFoundException } from '@nestjs/common';
import { TimeoutError } from 'rxjs';
import { MapRpcError } from './rpc-error-mapper.js';

/**
 * Status and body of the mapped exception.
 */
function Map(error: unknown): {
  status: number;
  body: Record<string, unknown>;
} {
  const exception = MapRpcError(error);

  return {
    status: exception.getStatus(),
    body: exception.getResponse() as Record<string, unknown>,
  };
}

describe('MapRpcError', () => {
  it.each([
    ['NOT_FOUND', 404],
    ['INVALID_GPX', 422],
    ['INVALID_PAYLOAD', 400],
    ['UPSTREAM_ERROR', 502],
    ['BUILDINGS_UNAVAILABLE', 502],
  ])('maps %s to %i', (code, status) => {
    const result = Map({ code, message: 'm' });

    expect(result.status).toBe(status);
    expect(result.body.code).toBe(code);
  });

  it('maps a timeout to 504', () => {
    expect(Map(new TimeoutError())).toMatchObject({
      status: 504,
      body: { code: 'TIMEOUT' },
    });
  });

  it('maps a refused connection to 503', () => {
    const error = Object.assign(new Error('connect ECONNREFUSED'), {
      code: 'ECONNREFUSED',
    });

    expect(Map(error)).toMatchObject({
      status: 503,
      body: { code: 'SERVICE_UNAVAILABLE' },
    });
  });

  it('maps a Nest internal error reply to 502', () => {
    expect(
      Map({ status: 'error', message: 'Internal server error' }),
    ).toMatchObject({ status: 502, body: { code: 'UPSTREAM_ERROR' } });
  });

  it('passes HttpExceptions through and maps unknown errors to 500', () => {
    expect(Map(new NotFoundException()).status).toBe(404);
    expect(Map(new Error('boom')).status).toBe(500);
  });
});
