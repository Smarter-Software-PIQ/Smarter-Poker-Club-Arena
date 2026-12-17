import type { PostgrestSingleResponse } from '@supabase/supabase-js';
import { missingMttArtworkColumn } from '../utils/mttLobbySelection';

/** Keep the same event scope, pagination and filters if the new column is
 * temporarily missing from the API's schema cache. No other failure retries. */
export async function readMttArtworkProjection<T>(
  read: (extraColumns: string) => PromiseLike<PostgrestSingleResponse<unknown>>,
  signal?: AbortSignal
): Promise<PostgrestSingleResponse<T>> {
  let result = await read(', mtt_artwork');
  if (!signal?.aborted && missingMttArtworkColumn(result.error)) result = await read('');
  // PostgREST cannot infer a composed projection. The caller supplies its
  // existing row shape, with mtt_artwork optional on both versions.
  return result as PostgrestSingleResponse<T>;
}
