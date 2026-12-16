import { supabase } from '../lib/supabase';
import { runWithRequestDeadline } from '../utils/requestDeadline';

export const MTT_ACCESS_UNAVAILABLE =
  'Could Not Verify Tournament Access. Check Again In Tournament Details.';

/** A code grants access to this signed-in player. It never travels with a payment. */
export async function mttEntryAccess(
  tournamentId: string,
  code: string | null = null,
  signal?: AbortSignal
) {
  try {
    const { data, error } = await runWithRequestDeadline(
      (requestSignal) =>
        supabase
          .rpc('mtt_entry_access', { p_tournament_id: tournamentId, p_code: code })
          .abortSignal(requestSignal),
      { signal }
    );
    // During rollout older databases have no protected events. Never interpret
    // a rejected code, policy error or network failure as an unprotected event.
    if (error) {
      if (code === null && error.code === 'PGRST202' && /\bmtt_entry_access\b/i.test(error.message))
        return 'legacy';
      throw new Error();
    }
    if (typeof data?.required !== 'boolean' || typeof data.admitted !== 'boolean')
      throw new Error();
    if (!data.required && !data.admitted) throw new Error();
    if (!data.required) return 'open';
    return data.admitted ? 'admitted' : 'required';
  } catch {
    // Do not propagate transport errors or diagnostics containing RPC arguments.
    throw new Error(MTT_ACCESS_UNAVAILABLE);
  }
}
