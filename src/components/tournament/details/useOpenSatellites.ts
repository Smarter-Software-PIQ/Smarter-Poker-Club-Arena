import { useEffect, useState } from 'react';
import { supabase } from '../../../lib/supabase';
import { TOURNAMENT_ARENA_EMBED } from '../../../services/TournamentService';
import { reportError } from '../../../utils/errorReporter';
import { runWithRequestDeadline } from '../../../utils/requestDeadline';
import { serverNow } from '../../../utils/serverClock';
import { mapSatelliteRowToCard, type SatelliteRow } from './useSatellites';

/** What the one line on the overview prints. No blind structure, no pools. */
const COLUMNS =
  'id, club_id, union_id, name, status, variant, tournament_type, format_contract, free_buy, buy_in_amount, buy_in_fee, max_players, current_players, start_time';
/** A day of satellites into one event, and no more. */
const LIMIT = 16;

/**
 * The next satellites that can still be entered, for the event's first screen.
 *
 * The full list (useSatellites: up to 200 rows, every structure, the viewer's
 * registrations) still loads only when the Satellites tab opens. A failed read
 * shows no line: the tab is where a failure is explained and retried.
 */
export function useOpenSatellites(tournamentId: string) {
  const [loaded, setLoaded] = useState<{ id: string; rows: SatelliteRow[] } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    (async () => {
      const { data, error } = await runWithRequestDeadline(
        (signal) =>
          supabase
            .from('tournaments')
            .select(`${COLUMNS}, ${TOURNAMENT_ARENA_EMBED}`)
            .eq('satellite_target_id', tournamentId)
            .in('status', ['ANNOUNCED', 'REGISTERING'])
            .gt('start_time', new Date(serverNow()).toISOString())
            .order('start_time', { ascending: true })
            .limit(LIMIT)
            .abortSignal(signal),
        { signal: controller.signal }
      );
      if (error) throw error;
      if (!controller.signal.aborted && Array.isArray(data))
        setLoaded({ id: tournamentId, rows: data as unknown as SatelliteRow[] });
    })().catch((error: unknown) => {
      if (!controller.signal.aborted) reportError(error, 'useOpenSatellites.fetch');
    });
    return () => controller.abort();
  }, [tournamentId]);
  return loaded?.id === tournamentId ? loaded.rows.map(mapSatelliteRowToCard) : [];
}
