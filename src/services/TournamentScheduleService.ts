/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  TOURNAMENT SCHEDULE SERVICE (2026-08-22)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Client wrapper for the recurring-tournament schedule RPCs
 * (supabase/migrations/20260822100100_tournament_schedules.sql):
 *
 *   fn_upsert_tournament_schedule(p_schedule jsonb)  -- create/update
 *   fn_delete_tournament_schedule(p_schedule_id)     -- soft delete (active=false)
 *
 * A schedule row describes WHEN tournaments should exist; the engine's spawner
 * creates the tournaments from `config`, which carries the SAME key shapes as
 * fn_create_tournament's p_config (build it with
 * tournamentService.buildRpcConfig and strip startTime — the spawner owns it).
 *
 * Writes are union-owner / union-admin / club-admin gated server-side; reads
 * are plain authenticated selects (RLS allows read only).
 */

import { mttCreateRefusal } from './mttCreateRefusal';
import { supabase, getAuthUser } from '../lib/supabase';
import {
  withTournamentScheduleCreateIntent,
  scheduleCreateScope,
  ScheduleCreateRefusedError,
  ScheduleCreateRetiredError,
} from './TournamentScheduleCreateIntent';
import { runWithRequestDeadline } from '../utils/requestDeadline';
import { resolveClubUUID } from '../utils/clubIdResolver';
import { reportError } from '../utils/errorReporter';
import { gameManagementService, PLAYERS_REGISTERED_TEXT } from './GameManagementService';
import { isUnlimitedMtt } from '../../server/src/tournament/tournamentEntryCapacity';
import {
  TOURNAMENT_CREATE_ERRORS,
  assertTournamentRpcConfig,
  tournamentCreateErrorMessage,
} from '../lib/tournamentCreationRules';

export interface TournamentScheduleRow {
  id: string;
  union_id: string | null;
  club_id: string;
  name: string;
  description: string | null;
  active: boolean;
  /** 0=Sunday .. 6=Saturday, in time_zone (UTC when it is null). */
  days_of_week: number[];
  /** 'HH:MM' 24h, in time_zone (UTC when it is null). */
  start_times_utc: string[];
  interval_minutes: number | null;
  config: Record<string, unknown>;
  /** IANA zone of the days and times; null = UTC (every pre-2026-09-24 row). */
  time_zone: string | null;
  created_at: string;
  updated_at: string;
}

/** When a schedule runs: the part of a row its owner edits in place. */
export type ScheduleRecurrence = Pick<
  TournamentScheduleRow,
  'days_of_week' | 'start_times_utc' | 'interval_minutes' | 'time_zone'
>;

/** One event a schedule already put on the board. */
export interface PostedScheduleEvent {
  id: string;
  start_time: string;
}

/** Why one recurring schedule could not put its event on the board. */
export interface ScheduleRefusal {
  schedule_id: string;
  schedule_name: string;
  /** A machine code; scheduleRefusalText owns the words. */
  reason: string;
  /** Null when the refusal is not about one dated start. */
  occurrence_start: string | null;
}

/**
 * True for a row of the hard-coded daily board (server/src/config/fixedBoard.ts,
 * 2026-10-16). The engine owns those rows: it re-writes them every ten minutes
 * and the database refuses an owner edit, so the owner screens show them as
 * fixed instead of offering a button that would only appear to work.
 */
export function isFixedBoardSchedule(row: Pick<TournamentScheduleRow, 'config'>): boolean {
  const cfg = row.config;
  return (
    !!cfg &&
    typeof cfg === 'object' &&
    !Array.isArray(cfg) &&
    (cfg.type === 'fixed_board' || typeof cfg.fixedBoard === 'string')
  );
}

export interface TournamentScheduleDraft {
  /** Present = update that row; absent = create. */
  id?: string;
  unionId?: string | null;
  clubId: string;
  name: string;
  description?: string;
  active?: boolean;
  daysOfWeek: number[];
  /** 'HH:MM' wall-clock times in timeZone (UTC when timeZone is null). */
  startTimesUtc: string[];
  /**
   * IANA zone the days and times are in (the creator's device zone). Omit on
   * an update to keep the stored zone; null means UTC. Editing a schedule
   * changes only instances the engine has not spawned yet.
   */
  timeZone?: string | null;
  intervalMinutes?: number | null;
  /** fn_create_tournament p_config shape, WITHOUT startTime. */
  config: Record<string, unknown>;
}

const SCHEDULE_ERRORS: Record<string, string> = {
  schedule_request_payload_changed: 'This Request Already Belongs To Different Schedule Settings.',
  schedule_request_target_changed:
    'The Original Schedule Changed Or Was Removed. It Was Not Created Again.',
  not_authenticated: 'You need to be signed in to manage schedules.',
  not_authorised: 'Only the union owner or an admin can manage this schedule.',
  schedule_not_found: 'That schedule no longer exists.',
  schedule_must_be_object: 'Schedule payload was malformed.',
  club_id_required: 'A schedule needs a club.',
  name_required: 'Give the schedule a name.',
  config_must_be_object: 'The tournament configuration is missing.',
  custom_level_breaks_not_supported:
    'Custom Level Breaks Are Not Supported. Remove Break Rows And Use The Synchronized Break Setting.',
  name_too_long: 'Use A Name Of 44 Characters Or Fewer.',
  schedule_is_fixed: 'This Event Is On The Fixed Daily Board And Keeps Its Name.',
  schedule_feeds_the_fixed_board:
    'A Satellite On The Fixed Daily Board Feeds This Event, So It Keeps Its Name.',
  days_of_week_required: 'Pick at least one day of the week.',
  days_of_week_out_of_range: 'Days of week must be Sunday through Saturday.',
  start_time_format_invalid: 'Start times must be HH:MM, 24-hour.',
  time_zone_unknown: 'Your time zone is not recognized. Set your device to a named time zone.',
  start_times_or_interval_required: 'Add at least one start time, or a repeat interval.',
  interval_minutes_out_of_range: 'The repeat interval must be 5 to 1440 minutes.',
  // The daily window (owner, 2026-11-03): tournaments start only from 6:00 AM
  // to 11:00 PM Chicago; 4:00 to 6:00 AM every game is closed for maintenance.
  tournament_start_outside_daily_hours:
    'Tournaments Can Start From 6:00 AM To 11:00 PM Chicago Time. Pick A Start Time In Those Hours.',
  // 20260924102056: an enforced commerce admission refuses a NEW recurring
  // schedule. The server's own `message` is shown (scheduleErrorText); this
  // is the same sentence for an answer that carries none.
  operating_access_required:
    'This Club Needs Active Operating Access To Create A New Tournament. Scheduled And Running Tournaments Are Not Affected.',
};

/**
 * A schedule's configuration is refused with the same codes, and the same
 * sentences, as a hand-created tournament (fn_tournament_config_refusal,
 * 20260924033701), so an unmapped schedule code falls through to that map.
 */
export function scheduleErrorText(code: string | undefined, serverMessage?: string | null): string {
  if (code === 'operating_access_required') {
    return tournamentCreateErrorMessage(code, serverMessage);
  }
  return (
    SCHEDULE_ERRORS[code ?? ''] ??
    TOURNAMENT_CREATE_ERRORS[code ?? ''] ??
    'Could not save the schedule.'
  );
}

function checkWeeklyReview(error: { code?: string; message?: string }) {
  if (error.code === '55000' && error.message === 'mtt_week_review_required')
    throw new Error(
      'Open Tournament Branding Studio And Choose Duplicate Weekly Schedule To Review The Start Times Before Activation.'
    );
}

class TournamentScheduleService {
  /** Create or update a schedule. Returns the schedule id. Throws on refusal. */
  async upsert(draft: TournamentScheduleDraft): Promise<string> {
    // The shared creation rules, schedule surface: refused here with the
    // owner-facing reason before the round trip, and again by
    // fn_upsert_tournament_schedule for any caller that skips this.
    assertTournamentRpcConfig(draft.config, { surface: 'schedule' });
    const payload = {
      id: draft.id ?? null,
      unionId: draft.unionId ?? null,
      clubId: draft.clubId,
      name: draft.name,
      description: draft.description ?? null,
      active: draft.active ?? true,
      daysOfWeek: draft.daysOfWeek,
      startTimesUtc: draft.startTimesUtc,
      ...(draft.timeZone !== undefined ? { timeZone: draft.timeZone } : {}),
      intervalMinutes: draft.intervalMinutes ?? null,
      config: isUnlimitedMtt({ ...draft.config, type: draft.config.type ?? 'mtt' })
        ? { ...draft.config, maxPlayers: null, max_players: null }
        : draft.config,
    };
    const save = async (requestId?: string, userId?: string): Promise<string> => {
      const { data, error } = requestId
        ? await runWithRequestDeadline(
            (signal) =>
              supabase
                .rpc('fn_create_tournament_schedule_request', {
                  p_schedule: payload,
                  p_request_id: requestId,
                  p_user_id: userId,
                })
                .abortSignal(signal),
            {
              timeoutError: () =>
                new Error(
                  'The Schedule Save Could Not Be Confirmed. Submit The Same Settings To Check Its Original Request.'
                ),
            }
          )
        : await supabase.rpc('fn_upsert_tournament_schedule', { p_schedule: payload });
      if (error) {
        if (draft.id) checkWeeklyReview(error);
        reportError(error, 'TournamentScheduleService.upsert');
        if (data === null && requestId) {
          const reason = mttCreateRefusal('schedule', payload.config, error);
          if (reason) throw new ScheduleCreateRefusedError(reason);
        }

        if (requestId && error.code === 'PGRST202')
          throw new Error(
            'Safe Schedule Creation Is Not Available Yet. The Original Request Is Retained.'
          );
        throw new Error(
          'The Schedule Save Could Not Be Confirmed. Submit The Same Settings To Check Its Original Request.'
        );
      }
      const res = data as {
        ok?: boolean;
        schedule_id?: string;
        request_id?: string;
        user_id?: string;
        request_state?: string;
        error?: string;
        message?: string;
      } | null;
      if (
        requestId &&
        res?.request_id === requestId &&
        res.user_id === userId &&
        res.request_state === 'retired' &&
        res.error === 'schedule_request_target_changed' &&
        typeof res.schedule_id === 'string' &&
        res.schedule_id.trim()
      )
        throw new ScheduleCreateRetiredError(
          res.schedule_id,
          'The Original Schedule Was Changed Or Removed. Submit Again To Create A New Schedule.'
        );
      if (res?.ok !== true || typeof res.schedule_id !== 'string' || !res.schedule_id.trim()) {
        if (
          requestId &&
          res?.request_id === requestId &&
          res.user_id === userId &&
          res.request_state === 'not_created'
        )
          throw new ScheduleCreateRefusedError(scheduleErrorText(res.error, res.message));
        throw new Error(scheduleErrorText(res?.error, res?.message));
      }
      if (requestId && (res.request_id !== requestId || res.user_id !== userId))
        throw new Error(
          'The Schedule Receipt Could Not Be Verified. Submit The Same Settings To Check Its Original Request.'
        );
      return res.schedule_id;
    };
    if (draft.id) return save();
    const { data: auth, error: authError } = await runWithRequestDeadline(() => getAuthUser());
    if (authError || !auth.user) throw new Error('Sign In Before Creating A Schedule.');
    const scope = scheduleCreateScope({
      userId: auth.user.id,
      clubId: draft.clubId,
      unionId: draft.unionId ?? null,
    });
    payload.clubId = scope.clubId;
    return withTournamentScheduleCreateIntent(scope, payload, (requestId) =>
      save(requestId, auth.user!.id)
    );
  }

  /** Flip active on an existing schedule without touching anything else. */
  async setActive(scheduleId: string, active: boolean): Promise<void> {
    if (active) {
      const { data, error } = await supabase.rpc('fn_upsert_tournament_schedule', {
        p_schedule: { id: scheduleId, active: true },
      });
      if (error) {
        checkWeeklyReview(error);
        reportError(error, 'TournamentScheduleService.setActive');
        throw new Error('Could not update the schedule.');
      }
      const res = data as { ok?: boolean; error?: string } | null;
      if (res?.ok !== true) throw new Error(scheduleErrorText(res?.error));
      return;
    }
    await this.deactivate(scheduleId);
  }

  /**
   * Change when a schedule runs, and nothing else. `active` is always sent: the
   * server reads an update without it as "on", which would switch a turned-off
   * schedule back on. `config`, club and union are left out so a page opened
   * earlier never writes an old copy of them back.
   */
  async setRecurrence(
    row: Pick<TournamentScheduleRow, 'id' | 'active'>,
    next: ScheduleRecurrence
  ): Promise<void> {
    const { data, error } = await supabase.rpc('fn_upsert_tournament_schedule', {
      p_schedule: {
        id: row.id,
        active: row.active,
        daysOfWeek: next.days_of_week,
        startTimesUtc: next.start_times_utc,
        intervalMinutes: next.interval_minutes,
        timeZone: next.time_zone,
      },
    });
    if (error) {
      checkWeeklyReview(error);
      reportError(error, 'TournamentScheduleService.setRecurrence');
      throw new Error('Could Not Update The Schedule.');
    }
    const res = data as { ok?: boolean; error?: string } | null;
    if (res?.ok !== true) throw new Error(scheduleErrorText(res?.error));
  }

  /**
   * Rename a schedule and nothing else (2026-12-31). The server changes the
   * schedule's name and the name its events are posted under together, from the
   * row as it is now, so a newer artwork or settings change is never undone.
   * Returns the name as saved.
   */
  async rename(scheduleId: string, name: string): Promise<string> {
    const { data, error } = await supabase.rpc('fn_rename_tournament_schedule', {
      p_schedule_id: scheduleId,
      p_name: name,
    });
    if (error) {
      reportError(error, 'TournamentScheduleService.rename');
      throw new Error('Could Not Rename The Tournament.');
    }
    const res = data as { ok?: boolean; name?: string; error?: string } | null;
    if (res?.ok !== true || !res.name) throw new Error(scheduleErrorText(res?.error));
    return res.name;
  }

  /** The events this schedule has on the board that nobody has entered. */
  async listEmptyEvents(scheduleId: string): Promise<PostedScheduleEvent[]> {
    const { data, error } = await runWithRequestDeadline((signal) =>
      supabase
        .from('tournaments')
        .select('id, start_time')
        .eq('schedule_id', scheduleId)
        .eq('current_players', 0)
        .in('status', ['ANNOUNCED', 'REGISTERING', 'SCHEDULED'])
        .order('start_time', { ascending: true })
        .abortSignal(signal)
    );
    if (error || !Array.isArray(data)) {
      if (error) reportError(error, 'TournamentScheduleService.listEmptyEvents');
      throw new Error('Could Not Read The Events On The Board.');
    }
    return data as PostedScheduleEvent[];
  }

  /**
   * Take empty events off the board through the game manager's own close
   * command. The server locks each event and refuses one a player has entered,
   * so an entry that arrives first always wins.
   */
  async removeEmptyEvents(
    ids: string[]
  ): Promise<{ removed: string[]; entered: number; failed: number }> {
    const out = { removed: [] as string[], entered: 0, failed: 0 };
    for (const id of ids) {
      try {
        await gameManagementService.close('tournament', id);
        out.removed.push(id);
      } catch (e) {
        if (e instanceof Error && e.message === PLAYERS_REGISTERED_TEXT) out.entered += 1;
        else {
          reportError(e, 'TournamentScheduleService.removeEmptyEvents');
          out.failed += 1;
        }
      }
    }
    return out;
  }

  /** Soft delete: sets active=false. Spawn history is preserved server-side. */
  async deactivate(scheduleId: string): Promise<void> {
    const { data, error } = await supabase.rpc('fn_delete_tournament_schedule', {
      p_schedule_id: scheduleId,
    });
    if (error) {
      reportError(error, 'TournamentScheduleService.deactivate');
      throw new Error('Could not deactivate the schedule.');
    }
    const res = data as { ok?: boolean; error?: string } | null;
    if (res?.ok !== true) throw new Error(scheduleErrorText(res?.error));
  }

  /**
   * The schedules of this club (or union) whose event could not be created.
   * The server answers only their managers; everyone else reads no rows.
   */
  async listRefusals(
    scope: { clubId: string } | { unionId: string },
    signal?: AbortSignal
  ): Promise<ScheduleRefusal[]> {
    const { data, error } = await runWithRequestDeadline(
      (requestSignal) =>
        supabase
          .rpc('fn_ca_tournament_schedule_refusals', {
            p_club_id: 'clubId' in scope ? scope.clubId : null,
            p_union_id: 'unionId' in scope ? scope.unionId : null,
          })
          .abortSignal(requestSignal),
      { signal }
    );
    // The page can be newer than the database for a few minutes.
    if (error?.code === 'PGRST202') return [];
    if (error || !Array.isArray(data)) throw error ?? new Error('Unreadable schedule refusals');
    return data as ScheduleRefusal[];
  }

  /** All schedules owned by a union, newest first. */
  async listForUnion(unionId: string, signal?: AbortSignal): Promise<TournamentScheduleRow[]> {
    return this.list({ unionId }, signal);
  }

  /** All schedules a standalone club runs for itself, newest first. */
  async listForClub(clubId: string, signal?: AbortSignal): Promise<TournamentScheduleRow[]> {
    const id = await resolveClubUUID(clubId, signal);
    if (!id) throw new Error('Could Not Load Recurring Schedules.');
    return this.list({ clubId: id }, signal);
  }

  private async list(
    owner: { unionId: string } | { clubId: string },
    signal?: AbortSignal
  ): Promise<TournamentScheduleRow[]> {
    const { data, error } = await runWithRequestDeadline(
      (requestSignal) => {
        const all = supabase
          .from('tournament_schedules')
          .select(
            'id, union_id, club_id, name, description, active, days_of_week, start_times_utc, interval_minutes, config, time_zone, created_at, updated_at'
          );
        const owned =
          'unionId' in owner
            ? all.eq('union_id', owner.unionId)
            : all.eq('club_id', owner.clubId).is('union_id', null);
        return owned.order('created_at', { ascending: false }).abortSignal(requestSignal);
      },
      { signal }
    );
    if (error || !Array.isArray(data)) {
      if (error) reportError(error, 'TournamentScheduleService.list');
      throw new Error('Could Not Load Recurring Schedules.');
    }
    return data as TournamentScheduleRow[];
  }
}

export const tournamentScheduleService = new TournamentScheduleService();
export default tournamentScheduleService;
