import type { ClientProxy } from '@nestjs/microservices';
import { firstValueFrom, timeout } from 'rxjs';
import { MapRpcError } from './rpc-error-mapper.js';

/**
 * Timeouts for TCP calls, ms.
 */
export const rpcTimeouts = {
  default: 15000,
  upload: 30000,
  generate: 120000,

  // Overpass worst case: 35 s + retry delay + 35 s
  buildings: 90000,
} as const;

/**
 * Send a TCP message and wait for one reply. Errors become HttpExceptions.
 */
export async function SendRpc<TResult, TPayload = unknown>(
  client: ClientProxy,
  pattern: string,
  payload: TPayload,
  timeoutMs: number = rpcTimeouts.default,
): Promise<TResult> {
  try {
    return await firstValueFrom(
      client.send<TResult, TPayload>(pattern, payload).pipe(timeout(timeoutMs)),
    );
  } catch (error) {
    throw MapRpcError(error);
  }
}
