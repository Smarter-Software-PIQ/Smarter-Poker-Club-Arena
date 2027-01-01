import {
  tournamentAddOnBreakIsNext,
  tournamentAddOnEntryBoundaryPassed,
} from '../utils/tournamentAddOnBoundary';
import { ADD_ON_BREAK_MS, addOnBreakMs } from '../../server/src/tournament/addOnBreakLength';
import { useEffect, useRef, useState } from 'react';
import { supabase } from '../lib/supabase';
import { subscribeTournamentStandings } from '../services/tournamentStandingsUpdates';
import { reportError } from '../utils/errorReporter';
import { serverNow } from '../utils/serverClock';
import { ownTurnActive, whenActionLaneClear } from '../lib/actionLane';

export interface TournamentAddOnBreak {
  phase: 'last_hand' | 'counting_down';
  endsAtMs: number | null;
  /** This break's own length once it is counting (60 or 90), else null. */
  totalSeconds: number | null;
  cost: number;
  chips: number;
}

export interface UpcomingAddOn {
  tournamentId: string;
  cost: number;
  chips: number;
}

/** The public pause notice is independent of the viewer's purchase entitlement.
 * Free Buy's early offer is not a break: its owner replaces that window only
 * after every dealer parks. Read that durable closing minute, never infer it
 * from the early entitlement's approaching deadline.
 */
export function useTournamentAddOnBreak(
  tournamentId: string | null | undefined,
  /** Told, from the same read, that the break follows this level. */
  onBreakIsNext?: (offer: UpcomingAddOn) => void
) {
  const onBreakIsNextRef = useRef(onBreakIsNext);
  onBreakIsNextRef.current = onBreakIsNext;
  const [shown, setShown] = useState<(TournamentAddOnBreak & { tournamentId: string }) | null>(
    null
  );
  useEffect(() => {
    setShown(null);
    if (!tournamentId) return;
    const currentTournamentId = tournamentId;
    let active = true;
    let reading = false;
    let pending = false;
    let retired = false;
    let dirty = false;
    let liveCountdown = false;
    let boundary: ReturnType<typeof setTimeout> | undefined;
    let stop: (() => void) | null = null;
    let visibilityAttached = false;

    const onVisibility = () => {
      if (!active || retired) return;
      if (typeof document !== 'undefined' && document.visibilityState !== 'hidden' && dirty) {
        dirty = false;
        void load();
      }
    };

    const removeListeners = () => {
      if (stop) {
        const teardown = stop;
        stop = null;
        teardown();
      }
      if (visibilityAttached && typeof document !== 'undefined') {
        visibilityAttached = false;
        document.removeEventListener('visibilitychange', onVisibility);
      }
    };

    const retire = () => {
      retired = true;
      pending = false;
      dirty = false;
      liveCountdown = false;
      if (boundary) {
        clearTimeout(boundary);
        boundary = undefined;
      }
      removeListeners();
      setShown(null);
    };

    async function load() {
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
            'current_level, late_reg_levels, rebuy_levels, late_reg_mins, started_at, status, add_on_available, addon_from_start, addon_period_triggered, addon_period_started_at, addon_period_ends_at, prize_pool_finalized, addon_cost, addon_chips, buy_in_amount, buy_in_fee, starting_chips'
          )
          .eq('id', currentTournamentId)
          .maybeSingle();
        // A queued invalidation requires a trailing read, not discarding this
        // successful owned response: busy tournaments may never become quiet.
        if (!active) return;
        if (boundary) clearTimeout(boundary);
        boundary = undefined;
        if (error) throw error;
        const start = Date.parse(String(row?.addon_period_started_at ?? ''));
        const end = Date.parse(String(row?.addon_period_ends_at ?? ''));
        // Retire ONLY on genuinely terminal tournament states — never on
        // `serverNow() >= end`, because `fn_thaw_platform` extends
        // `addon_period_ends_at` forward after a maintenance freeze.
        if (
          row &&
          (row.add_on_available !== true ||
            row.prize_pool_finalized === true ||
            row.status === 'COMPLETED' ||
            row.status === 'CANCELLED')
        ) {
          retire();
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
        if (tournamentAddOnBreakIsNext(row) && cost > 0 && chips > 0)
          onBreakIsNextRef.current?.({ tournamentId: currentTournamentId, cost, chips });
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
          !(row.addon_from_start === true && end - start > ADD_ON_BREAK_MS);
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
            setShown({
              tournamentId: currentTournamentId,
              phase: 'last_hand',
              endsAtMs: null,
              totalSeconds: null,
              cost,
              chips,
            });
            return;
          }
          if (!eligible || now >= end) {
            liveCountdown = false;
            setShown(null);
            return;
          }
          // A window opened inside a longer hold is still only a break at its end.
          const noticeStarts = Math.max(start, end - addOnBreakMs(row));
          if (now < noticeStarts) {
            liveCountdown = false;
            setShown(null);
            boundary = setTimeout(paint, noticeStarts - now);
            return;
          }
          liveCountdown = true;
          setShown({
            tournamentId: currentTournamentId,
            phase: 'counting_down',
            endsAtMs: end,
            totalSeconds: Math.round((end - noticeStarts) / 1000),
            cost,
            chips,
          });
          boundary = setTimeout(paint, end - now);
        };
        paint();
      } catch (error) {
        if (active && !pending) {
          if (boundary) clearTimeout(boundary);
          boundary = undefined;
          liveCountdown = false;
          setShown(null);
          reportError(error, 'useTournamentAddOnBreak.load', { tournamentId: currentTournamentId });
        }
      } finally {
        reading = false;
        if (active && pending && !retired) void load();
      }
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibility);
      visibilityAttached = true;
    }
    stop = subscribeTournamentStandings(currentTournamentId, () => void load(), {
      minIntervalMs: 5_000,
    });
    if (retired) {
      removeListeners();
    } else {
      void load();
    }
    return () => {
      active = false;
      removeListeners();
      if (boundary) {
        clearTimeout(boundary);
        boundary = undefined;
      }
    };
  }, [tournamentId]);
  return shown?.tournamentId === tournamentId ? shown : null;
}
