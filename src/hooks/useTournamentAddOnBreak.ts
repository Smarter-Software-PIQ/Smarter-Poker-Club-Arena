import { tournamentAddOnEntryBoundaryPassed } from '../utils/tournamentAddOnBoundary';
import { useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import { subscribeTournamentStandings } from '../services/tournamentStandingsUpdates';
import { reportError } from '../utils/errorReporter';
import { serverNow } from '../utils/serverClock';
import { ownTurnActive, whenActionLaneClear } from '../lib/actionLane';

export interface TournamentAddOnBreak {
  phase: 'last_hand' | 'counting_down';
  endsAtMs: number | null;
  cost: number;
  chips: number;
}

/** The public pause notice is independent of the viewer's purchase entitlement.
 * Free Buy's early offer is not a break: its owner replaces that window only
 * after every dealer parks. Read that durable closing minute, never infer it
 * from the early entitlement's approaching deadline.
 */
export function useTournamentAddOnBreak(tournamentId: string | null | undefined) {
  const [shown, setShown] = useState<(TournamentAddOnBreak & { tournamentId: string }) | null>(
    null
  );
  useEffect(() => {
    setShown(null);
    if (!tournamentId) return;
    let active = true;
    let reading = false;
    let pending = false;
    let retired = false;
    let dirty = false;
    let liveCountdown = false;
    let boundary: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      if (!active || retired) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        dirty = true;
        return;
      }
      if (reading) {
        pending = true;
        return;
      }
      reading = true;
      pending = false;
      try {
        if (!liveCountdown && ownTurnActive()) {
          await whenActionLaneClear();
          if (!active || retired) return;
          if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
            dirty = true;
            return;
          }
        }
        const { data: row, error } = await supabase
          .from('tournaments')
          .select(
            'current_level, late_reg_levels, rebuy_levels, late_reg_mins, started_at, status, add_on_available, addon_from_start, addon_period_triggered, addon_period_started_at, addon_period_ends_at, prize_pool_finalized, addon_cost, addon_chips, buy_in_amount, starting_chips'
          )
          .eq('id', tournamentId)
          .maybeSingle();
        // A queued invalidation requires a trailing read, not discarding this
        // successful owned response: busy tournaments may never become quiet.
        if (!active) return;
        if (boundary) clearTimeout(boundary);
        boundary = undefined;
        if (error) throw error;
        const start = Date.parse(String(row?.addon_period_started_at ?? ''));
        const end = Date.parse(String(row?.addon_period_ends_at ?? ''));
        const isEarlyFreeBuyWindow =
          row?.addon_from_start === true &&
          Number.isFinite(start) &&
          Number.isFinite(end) &&
          end - start > 60_000;
        const breakExpired =
          row?.addon_period_triggered === true &&
          !isEarlyFreeBuyWindow &&
          Number.isFinite(start) &&
          Number.isFinite(end) &&
          end > start &&
          serverNow() >= end;
        if (
          row &&
          (row.add_on_available !== true ||
            row.prize_pool_finalized === true ||
            row.status === 'COMPLETED' ||
            row.status === 'CANCELLED' ||
            breakExpired)
        ) {
          retired = true;
          pending = false;
          dirty = false;
          liveCountdown = false;
          setShown(null);
          return;
        }
        const cost = Number(row?.addon_cost || row?.buy_in_amount);
        /* AN ADD-ON PAYS THE STARTING STACK, EXACTLY (Dan 2026-11-01): "THE
           ADD ON SHOULD BE THE SAME AMOUNT OF CHIPS THAT YOU START WITH IN THE
           TOURNAMENT, NEVER LESS" and it "CAN NEVER EXCEED" it. Every creator
           writes addon_chips = starting_chips and the database pins it; the
           card shows addon_chips because that is what the money core pays,
           including on an event registered before the ruling, whose players
           keep the contract they entered under. */
        const chips = Number(row?.addon_chips || row?.starting_chips);
        const entryClosed = tournamentAddOnEntryBoundaryPassed(row, serverNow());
        const awaitingLastHand =
          entryClosed &&
          row?.add_on_available === true &&
          row.prize_pool_finalized !== true &&
          (row.addon_period_triggered === false ||
            (row.addon_from_start === true &&
              row.addon_period_triggered === true &&
              row.addon_period_started_at === null &&
              row.addon_period_ends_at === null));
        const eligible =
          row?.status === 'RUNNING' &&
          entryClosed &&
          row.add_on_available === true &&
          row.addon_period_triggered === true &&
          row.prize_pool_finalized !== true &&
          Number.isFinite(start) &&
          Number.isFinite(end) &&
          end > start &&
          Number.isFinite(cost) &&
          cost > 0 &&
          Number.isFinite(chips) &&
          chips > 0 &&
          !(row.addon_from_start === true && end - start > 60_000);
        const paint = () => {
          if (!active) return;
          const now = serverNow();
          if (
            awaitingLastHand &&
            Number.isFinite(cost) &&
            cost > 0 &&
            Number.isFinite(chips) &&
            chips > 0
          ) {
            liveCountdown = true;
            setShown({ tournamentId, phase: 'last_hand', endsAtMs: null, cost, chips });
            return;
          }
          if (!eligible || now >= end) {
            liveCountdown = false;
            if (
              eligible &&
              now >= end &&
              row?.addon_period_triggered === true &&
              !isEarlyFreeBuyWindow
            ) {
              retired = true;
              pending = false;
              dirty = false;
            }
            setShown(null);
            return;
          }
          const noticeStarts = Math.max(start, end - 60_000);
          if (now < noticeStarts) {
            liveCountdown = false;
            setShown(null);
            boundary = setTimeout(paint, noticeStarts - now);
            return;
          }
          liveCountdown = true;
          setShown({ tournamentId, phase: 'counting_down', endsAtMs: end, cost, chips });
          boundary = setTimeout(paint, end - now);
        };
        paint();
      } catch (error) {
        if (active && !pending) {
          if (boundary) clearTimeout(boundary);
          boundary = undefined;
          liveCountdown = false;
          setShown(null);
          reportError(error, 'useTournamentAddOnBreak.load', { tournamentId });
        }
      } finally {
        reading = false;
        if (active && pending && !retired) void load();
      }
    };
    const onVisibility = () => {
      if (!active || retired) return;
      if (typeof document !== 'undefined' && document.visibilityState !== 'hidden' && dirty) {
        dirty = false;
        void load();
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibility);
    }
    const stop = subscribeTournamentStandings(tournamentId, () => void load(), {
      minIntervalMs: 5_000,
    });
    void load();
    return () => {
      active = false;
      stop();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibility);
      }
      if (boundary) clearTimeout(boundary);
    };
  }, [tournamentId]);
  return shown?.tournamentId === tournamentId ? shown : null;
}
