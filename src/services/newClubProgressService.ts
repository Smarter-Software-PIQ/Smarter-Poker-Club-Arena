/**
 * WHERE NEW CLUBS STALL (2027-01-01): the platform owner's read.
 *
 * One database call, fn_ca_new_club_progress. The database decides who may ask,
 * which clubs are tests and which step each one reached; this reads the answer
 * into one shape and says when a step is not due yet. Nothing here writes.
 */
import { supabase } from '../lib/supabase';
import { reportError } from '../utils/errorReporter';

export type ClubKind = 'standalone' | 'union';

export interface NewClubWeek {
  /** The Monday the week began, in Chicago, as YYYY-MM-DD. */
  week: string;
  kind: ClubKind;
  created: number;
  joined: number;
  played: number;
  secondWeek: number;
  /** Open clubs whose second week is not over. */
  waiting: number;
}

export interface NewClub {
  id: string;
  name: string;
  kind: ClubKind;
  createdAt: string;
  open: boolean;
  /** 1 created, 2 somebody joined, 3 somebody played, 4 played in the second week. */
  step: 1 | 2 | 3 | 4;
  waiting: boolean;
}

export type NewClubAnswer =
  | { state: 'ready'; weeksShown: number; weeks: NewClubWeek[]; clubs: NewClub[] }
  | { state: 'not_owner' }
  | { state: 'failed' };

type Row = Record<string, unknown>;
const count = (value: unknown): number => {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) throw new Error(`not a count: ${String(value)}`);
  return n;
};
const KINDS: readonly ClubKind[] = ['standalone', 'union'];
const kindOf = (value: unknown): ClubKind => {
  const kind = KINDS.find((known) => known === value);
  if (!kind) throw new Error(`not a kind: ${String(value)}`);
  return kind;
};

/** Three outcomes: the counts, not yours to see, or could not be read. Never a made-up zero. */
export async function fetchNewClubProgress(): Promise<NewClubAnswer> {
  try {
    const { data, error } = await supabase.rpc('fn_ca_new_club_progress');
    if (error) throw error;
    const answer = (data ?? {}) as Row;
    if (answer.reason === 'not_owner') return { state: 'not_owner' };
    if (answer.ok !== true || !Array.isArray(answer.weeks) || !Array.isArray(answer.clubs))
      throw new Error('unexpected answer');
    return {
      state: 'ready',
      weeksShown: count(answer.weeks_shown),
      weeks: (answer.weeks as Row[]).map((w) => ({
        week: String(w.week),
        kind: kindOf(w.kind),
        created: count(w.created),
        joined: count(w.joined),
        played: count(w.played),
        secondWeek: count(w.second_week),
        waiting: count(w.second_week_waiting),
      })),
      clubs: (answer.clubs as Row[]).map((c) => ({
        id: String(c.id),
        name: String(c.name),
        kind: kindOf(c.kind),
        createdAt: String(c.created_at),
        open: c.open === true,
        step: count(c.step) as NewClub['step'],
        waiting: c.waiting === true,
      })),
    };
  } catch (error) {
    reportError(error, 'newClubProgress.read');
    return { state: 'failed' };
  }
}

/** The second week's figure: a zero nobody could have beaten yet is not a zero. */
export function secondWeekFigure(reached: number, waiting: number): string {
  return reached === 0 && waiting > 0 ? 'Not Due' : reached.toLocaleString('en-US');
}
