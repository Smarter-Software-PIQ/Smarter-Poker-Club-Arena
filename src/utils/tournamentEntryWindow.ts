/** Display projection of fn_tournament_late_registration_open / entry-window close.
 * The database remains authoritative for entry, capacity, funding and its clock.
 */
export interface TournamentEntryWindowRow {
  status?: string | null;
  current_level?: number | null;
  late_reg_levels?: number | null;
  rebuy_levels?: number | null;
  late_reg_mins?: number | null;
  started_at?: string | null;
  prize_pool_finalized?: boolean | null;
  add_on_available?: boolean | null;
  addon_from_start?: boolean | null;
  addon_period_triggered?: boolean | null;
  addon_period_started_at?: string | null;
  addon_period_ends_at?: string | null;
}

/**
 * Every database column read by `tournamentEntryWindowOpen` and
 * `tournamentLateRegAction`. Keep every late-reg-aware tournament query aligned
 * with this list so add-on / Free Buy windows are never misclassified as closed.
 */
export const TOURNAMENT_ENTRY_WINDOW_COLUMN_LIST = [
  'status',
  'current_level',
  'late_reg_levels',
  'rebuy_levels',
  'late_reg_mins',
  'started_at',
  'prize_pool_finalized',
  'add_on_available',
  'addon_from_start',
  'addon_period_started_at',
  'addon_period_ends_at',
] as const;

export const TOURNAMENT_ENTRY_WINDOW_COLUMNS = TOURNAMENT_ENTRY_WINDOW_COLUMN_LIST.join(', ');

/**
 * `levels` is the level window; when the event also configures late_reg_mins
 * that clock bounds it too (`minutes`), and whichever deadline passes first
 * closes entry for events without add-ons - fn_tournament_late_registration_open since
 * 20260926035534. A level clock that stalls can no longer hold entry open for
 * days past the advertised minutes.
 */
type EntryWindow =
  | { mode: 'levels'; cap: number; current: number; minutes?: number }
  | { mode: 'minutes'; minutes: number }
  | { mode: 'closed' };

export function tournamentEntryWindow(row: TournamentEntryWindowRow): EntryWindow {
  if (row.prize_pool_finalized === true) return { mode: 'closed' };
  // These are nonnegative integer columns in the database. Do not turn a
  // malformed/stale projection into a permissive registration advertisement.
  for (const value of [
    row.current_level,
    row.late_reg_levels,
    row.rebuy_levels,
    row.late_reg_mins,
  ]) {
    if (value != null && (!Number.isSafeInteger(value) || value < 0)) return { mode: 'closed' };
  }
  // Explicit zero suppresses the rebuy fallback, just like SQL COALESCE.
  const cap = row.late_reg_levels ?? row.rebuy_levels ?? 0;
  const minutes = row.late_reg_mins ?? 0;
  if (cap > 0) {
    return minutes > 0
      ? { mode: 'levels', cap, current: row.current_level ?? 0, minutes }
      : { mode: 'levels', cap, current: row.current_level ?? 0 };
  }
  return minutes > 0 ? { mode: 'minutes', minutes } : { mode: 'closed' };
}

/** The configured clock deadline (started_at + late_reg_mins), when there is one. */
export function tournamentEntryClockDeadlineMs(row: TournamentEntryWindowRow): number | null {
  const window = tournamentEntryWindow(row);
  const minutes = window.mode === 'closed' ? undefined : window.minutes;
  if (minutes === undefined || minutes <= 0) return null;
  const started = Date.parse(row.started_at ?? '');
  return Number.isFinite(started) ? started + minutes * 60000 : null;
}

export function tournamentInPlay(status?: string | null): boolean {
  return ['RUNNING', 'IN_PROGRESS', 'LATE_REG', 'LATE_REGISTRATION'].includes(
    String(status ?? '').toUpperCase()
  );
}

export function tournamentEntryWindowOpen(row: TournamentEntryWindowRow, now: number): boolean {
  if (!tournamentInPlay(row.status)) return false;
  const window = tournamentEntryWindow(row);
  if (row.add_on_available === true && row.prize_pool_finalized !== true) {
    if (
      !Number.isFinite(now) ||
      [row.current_level, row.late_reg_levels, row.rebuy_levels, row.late_reg_mins].some(
        (value) => value != null && (!Number.isSafeInteger(value) || value < 0)
      )
    )
      return false;
    // The level/clock boundary starts the add-on phase; it does not close admission.
    const end = Date.parse(row.addon_period_ends_at ?? '');
    const start = Date.parse(row.addon_period_started_at ?? '');
    // Legacy early offers are not the closing minute; the engine replaces them after drain.
    if (row.addon_from_start === true && Number.isFinite(start) && end - start > 60000) return true;
    if (Number.isFinite(end)) return now < end;
    return row.addon_period_ends_at == null;
  }
  if (window.mode === 'closed') return false;
  if (window.mode === 'levels' && window.current >= window.cap) return false;
  // A configured clock must be open too: whichever deadline passes first wins.
  if (window.minutes === undefined) return true;
  const deadline = tournamentEntryClockDeadlineMs(row);
  return deadline !== null && Number.isFinite(now) && now < deadline;
}

export interface TournamentLateRegAction {
  open: boolean;
  subline: string;
}

/**
 * Synchronous late-registration action state for tournament detail/lobby surfaces.
 *
 * Uses `tournamentEntryWindowOpen` as the single source of truth so the
 * Late Register button can never be hidden by an uninitialized async effect
 * state or a missing countdown string while the database window is open.
 */
export function tournamentLateRegAction(
  row: TournamentEntryWindowRow | null | undefined,
  nowMs: number
): TournamentLateRegAction {
  if (!row || !tournamentInPlay(row.status)) return { open: false, subline: '' };
  if (!tournamentEntryWindowOpen(row, nowMs)) return { open: false, subline: '' };
  if (row.add_on_available === true) {
    return { open: true, subline: 'Open Through Add-On' };
  }
  const window = tournamentEntryWindow(row);
  if (window.mode === 'levels') {
    const currentLevel = Math.max(0, Number(row.current_level) || 0);
    if (currentLevel >= window.cap) return { open: false, subline: '' };
    const levelsRemaining = window.cap - currentLevel;
    return {
      open: true,
      subline: `${levelsRemaining} Level${levelsRemaining !== 1 ? 's' : ''} Remaining`,
    };
  }
  if (window.mode === 'minutes') {
    const startedMs = Date.parse(String(row.started_at ?? ''));
    if (!Number.isFinite(startedMs)) return { open: true, subline: 'Late Reg Open' };
    const minsLeft = Math.ceil((startedMs + window.minutes * 60_000 - nowMs) / 60_000);
    if (minsLeft <= 0) return { open: false, subline: '' };
    return {
      open: true,
      subline: `${minsLeft} Min${minsLeft !== 1 ? 's' : ''} Remaining`,
    };
  }
  return { open: false, subline: '' };
}
