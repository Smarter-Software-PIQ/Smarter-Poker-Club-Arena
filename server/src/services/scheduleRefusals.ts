/**
 * A REFUSED OCCURRENCE TELLS THE PEOPLE WHO RUN THE SCHEDULE (2026-12-31).
 *
 * On December 30 a standalone club's owner saved a second daily event. The
 * insert was refused every minute for hours, logged as "already live
 * pre-start", and nobody in the club was told. The page an occurrence raises
 * (financial_alerts) is for staff, and only inside the last hour.
 *
 * This book keeps one row per refused occurrence in
 * public.tournament_schedule_refusals. Club and union managers read it through
 * fn_ca_tournament_schedule_refusals; no player can.
 *
 * It holds a short machine code, never database text, and it writes only when
 * an occurrence's reason changes or clears: a refusal repeated on every
 * 60-second poll is one write. Nothing here throws, so it can never cost a
 * spawn. The reader hides a row once its schedule was edited, switched off or
 * its occurrence exists, so a write this process could not make is not a notice
 * that never goes away.
 */
import { supabase } from './supabase.js';
import { reportError } from './errorReporter.js';

const TABLE = 'tournament_schedule_refusals';

/** The schedule columns a refusal is recorded against. */
export interface RefusedSchedule {
  id: string;
  updated_at?: string | null;
}

interface RefusalRow {
  occurrence_key: string;
  schedule_id: string;
  occurrence_start: string | null;
  reason: string;
  schedule_updated_at: string | null;
}

/** Refusals that name the platform's own pause or a lost answer, not the event. */
const PASSING =
  /OPERATOR_FLOOR_PARKED|TOURNAMENT_STARTS_PAUSED|PLATFORM_FROZEN|timeout|timed out|deadlock|could not serialize|fetch failed|network|connection|schema cache|rpc_error|rpc_threw|no_answer/i;

/** First match wins. The words shown for each code are in src/lib/scheduleRefusalText.ts. */
const REASONS: ReadonlyArray<readonly [RegExp, string]> = [
  [
    /cannot guarantee|guarantee is short by|guarantee_is_not_set_aside|short by \d|house_(?:short|cannot)/i,
    'guarantee_not_covered',
  ],
  // These quote the event's own name, which may contain any word below.
  [/^MIDWAY_FREE_BUY_/, 'not_created'],
  [/club in a union cannot spawn|union member club cannot operate/i, 'club_is_in_a_union'],
  [/CLUB_RETIRED|CLUB_NOT_FOUND/, 'club_closed'],
  [/more places than players/i, 'more_paid_places_than_players'],
  [/satellite/i, 'satellite_target_not_usable'],
  [/bounty/i, 'bounty_settings_refused'],
  [/rake_within|whole-dollar|buy_in/i, 'buy_in_not_allowed'],
  [/rebuy|add-?on/i, 'rebuy_settings_refused'],
];

/** The code for one machine refusal; null when it is only a passing problem. */
export function scheduleRefusalCode(message: string): string | null {
  // A named reason is about the event even when a transport word is beside it.
  const named = REASONS.find(([pattern]) => pattern.test(message));
  if (named) return named[1];
  return PASSING.test(message) ? null : 'not_created';
}

export class ScheduleRefusalBook {
  /** What the table holds, by occurrence key. Null until it has been read. */
  private rows: Map<string, RefusalRow> | null = null;

  constructor(private readonly now: () => number = Date.now) {}

  /**
   * `start` is null when the refusal is not about one dated occurrence (an
   * interval schedule, or a row that cannot be read at all).
   */
  async refused(
    schedule: RefusedSchedule,
    occurrenceKey: string,
    start: Date | null,
    reason: string
  ): Promise<void> {
    await this.guarded(async (rows) => {
      const row: RefusalRow = {
        occurrence_key: occurrenceKey,
        schedule_id: schedule.id,
        occurrence_start: start ? start.toISOString() : null,
        reason,
        schedule_updated_at: schedule.updated_at ?? null,
      };
      const held = rows.get(occurrenceKey);
      if (held?.reason === reason && held.schedule_updated_at === row.schedule_updated_at) return;
      const { error } = await supabase
        .from(TABLE)
        .upsert(
          { ...row, refused_at: new Date(this.now()).toISOString() },
          { onConflict: 'occurrence_key' }
        );
      if (error) throw new Error(error.message);
      rows.set(occurrenceKey, row);
      // A newer occurrence speaks for the ones whose start has passed.
      await this.remove(rows, this.passed(rows, schedule.id));
    });
  }

  /** The occurrence is on the board: its row goes, and the past ones with it. */
  async created(scheduleId: string, occurrenceKey: string): Promise<void> {
    await this.guarded(async (rows) => {
      const undated = [...rows.values()]
        .filter((r) => r.schedule_id === scheduleId && r.occurrence_start === null)
        .map((r) => r.occurrence_key);
      await this.remove(rows, [
        ...new Set([
          ...(rows.has(occurrenceKey) ? [occurrenceKey] : []),
          ...undated,
          ...this.passed(rows, scheduleId),
        ]),
      ]);
    });
  }

  private passed(rows: Map<string, RefusalRow>, scheduleId: string): string[] {
    const nowMs = this.now();
    return [...rows.values()]
      .filter(
        (r) =>
          r.schedule_id === scheduleId &&
          r.occurrence_start !== null &&
          Date.parse(r.occurrence_start) < nowMs
      )
      .map((r) => r.occurrence_key);
  }

  private async remove(rows: Map<string, RefusalRow>, keys: string[]): Promise<void> {
    if (keys.length === 0) return;
    const { error } = await supabase.from(TABLE).delete().in('occurrence_key', keys);
    if (error) throw new Error(error.message);
    for (const key of keys) rows.delete(key);
  }

  /** Read the table once per process, then run; a failure waits for the next call. */
  private async guarded(work: (rows: Map<string, RefusalRow>) => Promise<void>): Promise<void> {
    try {
      if (!this.rows) {
        const { data, error } = await supabase
          .from(TABLE)
          .select('occurrence_key, schedule_id, occurrence_start, reason, schedule_updated_at');
        if (error) throw new Error(error.message);
        this.rows = new Map(
          ((data ?? []) as RefusalRow[]).map((row) => [row.occurrence_key, row] as const)
        );
      }
      await work(this.rows);
    } catch (err: unknown) {
      reportError(
        new Error(
          `[ScheduledTournaments] schedule refusal record failed: ${(err as Error)?.message ?? err}`
        ),
        'ScheduledTournaments.refusal_record_failed'
      );
    }
  }
}
