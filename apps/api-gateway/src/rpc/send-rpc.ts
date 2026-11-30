import type { ClientProxy } from '@nestjs/microservices';
import { firstValueFrom, timeout } from 'rxjs';
import { MapRpcError } from './rpc-error-mapper.js';

/**
 * Timeouts for TCP calls, ms.
 */
export const rpcTimeouts = {
  default: 15000,
  upload: 30000,

  // Every step of one generation: a large dense area (Bangkok 9.6 km at
  // 200 mm) takes about 60 s of mesh work alone, plus a first Overpass
  // download of up to 60 s on a slower machine
  generate: 300000,

  // Overpass download budget (60 s, retry included) plus building the layer
  // (buildings and roads)
  buildings: 75000,

  // Wikidata budget (15 s) plus a wait behind a sitelink download
  placeSearch: 30000,

  // Nameplate files and files built at download (the GLB reads every part
  // STL of a model), plus a wait behind another build of the same project
  bundle: 120000,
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
