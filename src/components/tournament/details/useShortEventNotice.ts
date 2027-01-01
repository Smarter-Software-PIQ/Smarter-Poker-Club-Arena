import { useEffect, useRef, useState } from 'react';
import { supabase } from '../../../lib/supabase';
import { reportError } from '../../../utils/errorReporter';
import { runWithRequestDeadline } from '../../../utils/requestDeadline';
import { serverNow } from '../../../utils/serverClock';
import { isUnlimitedTournamentFormat } from '../../../utils/tournamentPresentation';

/** Said from ten minutes before the start (fn_ca_short_event_notice agrees). */
const NOTICE_LEAD_MS = 10 * 60_000;
/** An unchanged field is asked about at most this often, however fast the screen refreshes. */
const REASK_MS = 30_000;

export interface ShortEventNotice {
  playersNeeded: number;
  /** When everyone is refunded if it stays short; null when nothing may be said. */
  refundAtMs: number | null;
}

export function parseShortEventNotice(raw: unknown): ShortEventNotice | null {
  const row = (Array.isArray(raw) ? raw[0] : raw) as Record<string, unknown> | null | undefined;
  const playersNeeded = Number(row?.players_needed);
  if (!row || !Number.isSafeInteger(playersNeeded) || playersNeeded < 1) return null;
  const refundAtMs = typeof row.refund_at === 'string' ? Date.parse(row.refund_at) : NaN;
  return { playersNeeded, refundAtMs: Number.isFinite(refundAtMs) ? refundAtMs : null };
}

/**
 * WHAT A SHORT EVENT NEEDS (2026-12-30). A scheduled event one player short sat
 * for hours and nobody was told why. The database decides both answers; this
 * only asks, and it has no timer of its own: the screen replaces the tournament
 * row on every refresh, and that is what asks again. A failed read says nothing.
 */
export function useShortEventNotice(
  tournament: {
    id: string;
    status?: string | null;
    start_time?: string | null;
    min_players?: number | null;
    format_contract?: unknown;
  },
  entered: number
): ShortEventNotice | null {
  const [answer, setAnswer] = useState<{ key: string; notice: ShortEventNotice | null } | null>(
    null
  );
  const asked = useRef({ key: '', at: 0, failed: false });
  const startMs = Date.parse(String(tournament.start_time ?? ''));
  const short =
    String(tournament.status ?? '').toUpperCase() === 'REGISTERING' &&
    isUnlimitedTournamentFormat(tournament) &&
    entered <
      Math.max(tournament.format_contract === 'mtt-v2' ? 3 : 2, tournament.min_players || 3);
  // A new field size or start time is a new question; the old answer is not shown for it.
  const key = short ? `${tournament.id}|${startMs}|${entered}` : '';
  const currentKey = useRef(key);
  currentKey.current = key;

  useEffect(() => {
    if (!key || !(serverNow() >= startMs - NOTICE_LEAD_MS)) return;
    const last = asked.current;
    if (last.key === key && Date.now() - last.at < REASK_MS) return;
    const failedBefore = last.failed;
    asked.current = { key, at: Date.now(), failed: failedBefore };
    void (async () => {
      try {
        const { data, error } = await runWithRequestDeadline((signal) =>
          supabase
            .rpc('fn_ca_short_event_notice', { p_tournament_id: tournament.id })
            .abortSignal(signal)
        );
        if (error) throw error;
        if (currentKey.current !== key) return;
        asked.current.failed = false;
        setAnswer({ key, notice: parseShortEventNotice(data) });
      } catch (e) {
        if (currentKey.current !== key) return;
        asked.current.failed = true;
        setAnswer({ key, notice: null });
        // One report per outage, not one per refresh.
        if (!failedBefore) {
          reportError(e, 'DetailOverviewTab.short_event_notice_failed', {
            tournamentId: tournament.id,
          });
        }
      }
    })();
    // The row object is replaced on every refresh: that is the only clock here.
  }, [tournament, key, startMs]);

  return key && answer?.key === key ? answer.notice : null;
}
