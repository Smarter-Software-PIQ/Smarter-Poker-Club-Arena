import { supabase } from './supabase';
import { safeErrorMessage } from '../utils/safeErrorMessage';

/**
 * Horses in a club outside every union (owner order, 2027-01-01). Every figure and every rule is the database's own
 * answer (fn_club_horses_state, fn_club_horses_set); this only reads it.
 */
export interface ClubHorses {
  refusal: string | null;
  enabled: boolean;
  maxHorses: number | null;
  maxChips: number | null;
  stoppedReason: string | null;
  playing: number;
  atRisk: number;
  chipsOut: number;
  result: number;
  bank: number;
  waitingFor: 'limit' | 'bank' | 'horse' | null;
  /** What Horses lost in the last `limitDays` days. Null from a database that still counts since they were turned on. */
  lostLately: number | null;
  limitDays: number;
  /** The most the owner has allowed, for a co-owner who may not raise it. */
  ownerMaxChips: number | null;
  mayRaise: boolean;
  /** Horses in Sit & Gos and tournaments, or null where the database does not offer them to this club. */
  events: ClubHorseEvents | null;
}

export interface ClubHorseEvents {
  enabled: boolean;
  /** Horses entered in events that have not started, and in events that have. */
  waiting: number;
  playing: number;
  waitingFor: 'limit' | 'bank' | 'horse' | null;
}

const figure = (value: unknown): number | null => {
  const n = value === null || value === undefined || value === '' ? NaN : Number(value);
  return Number.isFinite(n) ? n : null;
};

const need = (value: unknown): 'limit' | 'bank' | 'horse' | null =>
  value === 'limit' || value === 'bank' || value === 'horse' ? value : null;

/** The club's Horses, or null when this club has no such setting for this person (or the answer is not one). */
export function parseClubHorses(data: unknown): ClubHorses | null {
  const d = data as Record<string, unknown> | null;
  if (!d || typeof d !== 'object' || d.success !== true || d.available !== true) return null;
  const [playing, chipsOut, atRisk, result, bank] = [
    d.playing,
    d.chips_out,
    d.at_risk,
    d.result,
    d.bank,
  ].map(figure);
  if (playing === null || chipsOut === null || atRisk === null || result === null || bank === null)
    return null;
  const [waiting, started] = [figure(d.events_waiting), figure(d.events_finishing)];
  return {
    refusal: typeof d.refusal === 'string' ? d.refusal : null,
    enabled: d.enabled === true,
    maxHorses: figure(d.max_horses),
    maxChips: figure(d.max_chips),
    stoppedReason: typeof d.stopped_reason === 'string' ? d.stopped_reason : null,
    playing,
    chipsOut,
    atRisk,
    result,
    bank,
    waitingFor: need(d.waiting_for),
    lostLately: figure(d.lost_7_days),
    limitDays: figure(d.limit_days) ?? 7,
    ownerMaxChips: figure(d.owner_max_chips),
    mayRaise: d.may_raise !== false,
    events:
      d.events_available === true && waiting !== null && started !== null
        ? {
            enabled: d.events_enabled === true,
            waiting,
            playing: started,
            waitingFor: need(d.events_waiting_for),
          }
        : null,
  };
}

export async function readClubHorses(clubId: string): Promise<ClubHorses | null> {
  const { data, error } = await supabase.rpc('fn_club_horses_state', { p_club_id: clubId });
  if (error) throw error;
  return parseClubHorses(data);
}

/** The limits as typed, or the sentence that says what is missing. */
export function readLimits(
  horses: string,
  chips: string
): { maxHorses: number; maxChips: number } | string {
  const maxHorses = Number(horses.trim());
  if (!horses.trim() || !Number.isInteger(maxHorses) || maxHorses < 1 || maxHorses > 12)
    return 'Choose From 1 To 12 Horses';
  const typed = chips.replace(/,/g, '').trim();
  if (!/^\d+(\.\d{1,2})?$/.test(typed) || !(Number(typed) > 0) || Number(typed) > 1_000_000_000)
    return 'Enter The Most Chips The Bank May Risk';
  return { maxHorses, maxChips: Number(typed) };
}

type Saved = { ok: true; state: ClubHorses } | { ok: false; message: string };

async function save(call: () => PromiseLike<{ data: unknown; error: unknown }>): Promise<Saved> {
  try {
    const { data, error } = await call();
    if (error) return { ok: false, message: safeErrorMessage(error) };
    const state = parseClubHorses(data);
    if (state) return { ok: true, state };
    const said = (data as { error?: unknown } | null)?.error;
    return {
      ok: false,
      message: typeof said === 'string' ? said : 'Horses Could Not Be Changed. Please Try Again.',
    };
  } catch (err) {
    return { ok: false, message: safeErrorMessage(err) };
  }
}

export const saveClubHorses = (
  clubId: string,
  enabled: boolean,
  limits: { maxHorses: number; maxChips: number } | null
): Promise<Saved> =>
  save(() =>
    supabase.rpc('fn_club_horses_set', {
      p_club_id: clubId,
      p_enabled: enabled,
      p_max_horses: limits?.maxHorses ?? null,
      p_max_chips: limits?.maxChips ?? null,
    })
  );

/** Sit & Gos and tournaments, the second switch. */
export const saveClubHorseEvents = (clubId: string, enabled: boolean): Promise<Saved> =>
  save(() => supabase.rpc('fn_club_horses_set_events', { p_club_id: clubId, p_enabled: enabled }));
