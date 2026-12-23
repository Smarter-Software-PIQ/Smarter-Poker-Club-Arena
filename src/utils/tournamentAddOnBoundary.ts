import { tournamentInPlay } from './tournamentEntryWindow';

/** Presentation follows the locked purchase authority; it never grants eligibility. */
export function tournamentAddOnEntryBoundaryPassed(
  row: Record<string, unknown> | null | undefined,
  now: number
): boolean {
  if (!row || !tournamentInPlay(String(row.status ?? '')) || row.current_level == null)
    return false;
  const level = Number(row.current_level);
  const cap = Number(row.late_reg_levels ?? row.rebuy_levels ?? 0);
  if (!Number.isFinite(level) || !Number.isFinite(cap)) return false;
  const mins = Number(row.late_reg_mins);
  const started = Date.parse(String(row.started_at ?? ''));
  const minsPassed =
    Number.isFinite(mins) && mins > 0 && Number.isFinite(started) && now >= started + mins * 60_000;
  const levelPassed = cap > 0 ? level >= cap : !(Number.isFinite(mins) && mins > 0);
  if (!levelPassed && !minsPassed) return false;
  const start = Date.parse(String(row.addon_period_started_at ?? ''));
  const end = Date.parse(String(row.addon_period_ends_at ?? ''));
  return !(row.addon_from_start === true && end - start > 60_000);
}
