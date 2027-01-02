import { supabase } from '../lib/supabase';
import { parseClubFinancialsPayload } from '../utils/clubFinancialsPayload';

/**
 * CLUB HEALTH, for the owner and co-owners (owner order, 2027-01-02). Each figure is read from the place that already
 * owns it, so this view can never disagree with the page it came from: rake from Club Financials' own read over Club
 * Financials' own week, the balance check from the Cashier's. fn_club_health adds only
 * what nothing else answers.
 */
export interface ClubHealthNow {
  bank: number;
  inWallets: number;
  atTables: number;
  withHorses: number;
  members: number;
  membersSeen: number;
  eventsDue: number;
  eventsShort: number;
}

const figure = (value: unknown): number | null => {
  const n = value === null || value === undefined || value === '' ? NaN : Number(value);
  return Number.isFinite(n) ? n : null;
};

/** The figures, or null for somebody who is not shown them and for a database that does not have them yet. */
export async function readClubHealth(clubId: string): Promise<ClubHealthNow | null> {
  const { data, error } = await supabase.rpc('fn_club_health', { p_club_id: clubId });
  if (error) {
    if (error.code === 'PGRST202') return null;
    throw error;
  }
  const d = data as Record<string, unknown> | null;
  if (!d || d.success !== true) return null;
  const read = [
    d.bank,
    d.in_wallets,
    d.at_tables,
    d.with_horses,
    d.members,
    d.members_seen,
    d.events_due,
    d.events_short,
  ].map(figure);
  if (d.club_id !== clubId || read.some((n) => n === null))
    throw new Error('Club health could not be read');
  const [bank, inWallets, atTables, withHorses, members, membersSeen, eventsDue, eventsShort] =
    read as number[];
  return { bank, inWallets, atTables, withHorses, members, membersSeen, eventsDue, eventsShort };
}

export interface RakeWeek {
  rake: number;
  fees: number;
}

const day = (from: Date, back: number) => {
  const d = new Date(from);
  d.setUTCDate(d.getUTCDate() - back);
  return d.toISOString().slice(0, 10);
};

/** The week Club Financials opens on (today and the six days before it, UTC), and the seven days before that. */
export function financialWeeks(now = new Date()): { start: string; end: string }[] {
  return [
    { start: day(now, 6), end: day(now, 0) },
    { start: day(now, 13), end: day(now, 7) },
  ];
}

export async function readRakeWeeks(
  clubId: string,
  now = new Date()
): Promise<{ week: RakeWeek; before: RakeWeek }> {
  const [week, before] = await Promise.all(
    financialWeeks(now).map(async ({ start, end }) => {
      const { data, error } = await supabase.rpc('ca_club_financials', {
        p_club_id: clubId,
        p_start: start,
        p_end: end,
      });
      if (error) throw error;
      const { totals } = parseClubFinancialsPayload(data, { clubId, start, end });
      return { rake: totals.gross_rake, fees: totals.tournament_fees };
    })
  );
  return { week, before };
}

export interface HorseMoney {
  visits: number;
  lent: number;
  returned: number;
  result: number;
  rake: number;
}
export interface HorseRecord {
  totals: HorseMoney;
  stillOut: { visits: number; lent: number };
  weeks: (HorseMoney & { start: string; end: string })[];
}

const money = (value: unknown): HorseMoney | null => {
  const d = (value ?? {}) as Record<string, unknown>;
  const [visits, lent, returned, result, rake] = [
    d.visits,
    d.lent,
    d.returned,
    d.result,
    d.rake,
  ].map(figure);
  if (visits === null || lent === null || returned === null || result === null || rake === null)
    return null;
  return { visits, lent, returned, result, rake };
};

/** What the bank lent Horses and what came back, by accounting week. Null when there is no such record to show. */
export async function readHorseRecord(clubId: string): Promise<HorseRecord | null> {
  const { data, error } = await supabase.rpc('fn_club_horse_record', {
    p_club_id: clubId,
    p_days: 56,
  });
  if (error) {
    if (error.code === 'PGRST202') return null;
    throw error;
  }
  const d = data as Record<string, unknown> | null;
  if (!d || d.success !== true) return null;
  const totals = money(d.totals);
  const out = (d.still_out ?? {}) as Record<string, unknown>;
  const [outVisits, outLent] = [figure(out.visits), figure(out.lent)];
  if (!totals || outVisits === null || outLent === null || !Array.isArray(d.weeks))
    throw new Error('The Horse record could not be read');
  const weeks = d.weeks.map((row: Record<string, unknown>) => {
    const week = money(row);
    if (!week || typeof row.week_start !== 'string' || typeof row.week_end !== 'string')
      throw new Error('The Horse record could not be read');
    return { ...week, start: row.week_start, end: row.week_end };
  });
  return { totals, stillOut: { visits: outVisits, lent: outLent }, weeks };
}
