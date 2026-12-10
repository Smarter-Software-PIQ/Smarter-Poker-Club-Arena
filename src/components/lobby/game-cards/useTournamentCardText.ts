import { useEffect, useState } from 'react';
import { runWithRequestDeadline } from '../../../utils/requestDeadline';
import { backgroundReadOutage, isNetworkStall } from '../../../lib/backgroundReadOutage';
import { titleCase } from '../../../utils/titleCase';
import { isRecordedSatelliteTournament } from '../../../utils/tournamentFilters';
import { mttPhaseText, type LobbyTournamentRow } from '../lobbyEntries';
import { useSharedSecondTick } from '../useSharedSecondTick';
import type { ArenaGameCardData } from './arenaGameCardTypes';

// Deduplicate concurrent cards for the same destination, without retaining a
// stale name across later lobby visits. Rejections remain visible and retryable.
const pendingTargets = new Map<string, Promise<string | null>>();
function targetName(id: string): Promise<string | null> {
  const pending = pendingTargets.get(id);
  if (pending) return pending;
  const request = runWithRequestDeadline(async (signal) => {
    // Cash and ordinary tournament cards are render-only. Initialize the
    // database client only when a satellite actually needs its target name.
    const { supabase } = await import('../../../lib/supabase');
    if (signal.aborted) throw new DOMException('The Request Was Cancelled.', 'AbortError');
    const { data, error } = await supabase
      .from('tournaments')
      .select('name')
      .eq('id', id)
      .abortSignal(signal)
      .maybeSingle();
    if (error) throw error;
    return data?.name ? titleCase(data.name) : null;
  });
  pendingTargets.set(id, request);
  void request.then(
    () => pendingTargets.delete(id),
    () => pendingTargets.delete(id)
  );
  return request;
}

export function useTournamentCardText(data: ArenaGameCardData) {
  const source = data.source?.kind === 'mtt' ? data.source : undefined;
  const now = useSharedSecondTick(
    Boolean(source && !['closed', 'completed'].includes(source.status))
  );
  const row =
    data.source?.kind !== 'cash' ? (data.source?.raw as LobbyTournamentRow | undefined) : undefined;
  const target = row?.satellite_target_id || row?.satellite_target || '';
  const resolvedDestination = useSatelliteDestination(target);
  const destination =
    resolvedDestination ||
    (row && isRecordedSatelliteTournament({ ...row })
      ? 'Satellite Destination Unavailable'
      : undefined);
  const phase = source ? mttPhaseText(source, now) : data.startsIn;
  return { phase: phase || data.statusLabel, destination };
}

/**
 * A STALLED READ IS RETRIED, NOT PRINTED AS "UNAVAILABLE" (2026-12-10).
 * A lobby holds many satellite cards, and when the player's network stalled
 * every card filed its own RequestDeadlineError (58 rows from one lobby in an
 * hour) and then said "Satellite Destination Unavailable" for good, although
 * the target existed. A stall now keeps "Loading" and asks again with backoff
 * (30 s doubling to 5 min, sooner when the browser comes back online), and the
 * whole lobby files one report per outage. A target the server really cannot
 * resolve still reads "Unavailable" and is still reported every time.
 */
const SATELLITE_RETRY_BASE_MS = 30_000;
const satelliteOutage = backgroundReadOutage('TournamentCard.satelliteDestination', {
  baseMs: SATELLITE_RETRY_BASE_MS,
  capMs: 5 * 60_000,
});

export function useSatelliteDestination(target: string | null | undefined) {
  const [resolved, setResolved] = useState<{ id: string; name: string | null } | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!target) return;
    let active = true;
    let retry: ReturnType<typeof setTimeout> | null = null;
    const again = () => {
      if (!active) return;
      if (retry !== null) clearTimeout(retry);
      retry = null;
      window.removeEventListener('online', again);
      setAttempt((n) => n + 1);
    };
    void targetName(target).then(
      (name) => {
        satelliteOutage.succeed();
        if (active) setResolved({ id: target, name });
      },
      (error) => {
        satelliteOutage.fail(error);
        if (!active) return;
        if (isNetworkStall(error)) {
          retry = setTimeout(again, Math.max(SATELLITE_RETRY_BASE_MS, satelliteOutage.delayMs()));
          window.addEventListener('online', again);
          return;
        }
        setResolved({ id: target, name: null });
      }
    );
    return () => {
      active = false;
      if (retry !== null) clearTimeout(retry);
      window.removeEventListener('online', again);
    };
  }, [target, attempt]);
  return !target
    ? undefined
    : resolved?.id === target
      ? resolved.name
        ? `Wins A Seat Into ${resolved.name}`
        : 'Satellite Destination Unavailable'
      : 'Loading Satellite Destination...';
}
