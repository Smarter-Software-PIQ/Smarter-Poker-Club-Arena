import { supabase } from '../lib/supabase';
import { countInactiveMembers } from './clubInactivity';

/** The words a table that can be played carries. The engine writes only these
 *  two; five screens asked for 'active' and told owners no table was running. */
export const LIVE_TABLE_STATUSES = ['waiting', 'running'] as const;

/** Live tables in a club's games (`clubGamesOrFilter`), counted by the server:
 *  the closed ones run to hundreds of thousands and a page of rows is no count. */
export async function countLiveTables(scope: string, seatedOnly = false): Promise<number> {
  let query = supabase
    .from('tables')
    .select('id', { count: 'exact', head: true })
    .or(scope)
    .in('status', [...LIVE_TABLE_STATUSES])
    .not('is_deleted', 'is', true);
  if (seatedOnly) query = query.gt('current_players', 0);
  const { count, error } = await query;
  if (error) throw error;
  if (typeof count !== 'number') throw new Error('The table count did not arrive');
  return count;
}

export interface ClubWeek {
  members: number;
  seatedNow: number;
  rakedHands: number;
  /** Cash rake and tournament fees, today and the six days before it. */
  income: number;
  /** The seven days before those, to say which way the club is going. */
  incomeBefore: number;
}

/** The same figures the Club Dashboard shows, from the same place. */
export async function readClubWeek(clubId: string): Promise<ClubWeek> {
  const { data, error } = await supabase.rpc('ca_club_dashboard_stats', { p_club_id: clubId });
  if (error) throw error;
  if (!data) throw new Error('The club figures did not arrive');
  const days = (data.daily_series ?? []) as { d: string; rake: number; tournament_fees: number }[];
  const sum = (part: typeof days) =>
    part.reduce((all, day) => all + Number(day.rake || 0) + Number(day.tournament_fees || 0), 0);
  const inOrder = [...days].sort((a, b) => a.d.localeCompare(b.d));
  return {
    members: Number(data.total_members ?? 0),
    seatedNow: Number(data.seated_now ?? 0),
    rakedHands: Number(data.raked_hands_week ?? 0),
    income: sum(inOrder.slice(-7)),
    incomeBefore: sum(inOrder.slice(0, -7)),
  };
}

// The roster is read in full to answer this, and the health card reloads on
// every chip movement. Who came back this week does not change by the minute.
const SEEN_FOR_MS = 10 * 60_000;
const seen = new Map<string, { at: number; read: ReturnType<typeof countInactiveMembers> }>();
export function membersSeenThisWeek(clubId: string, now = Date.now()) {
  const kept = seen.get(clubId);
  if (kept && now - kept.at < SEEN_FOR_MS) return kept.read;
  const read = countInactiveMembers(clubId, 7, now);
  seen.set(clubId, { at: now, read });
  read.catch(() => seen.delete(clubId));
  return read;
}

/** What each part counts for. The card prints these, so it cannot say otherwise. */
export const HEALTH_WEIGHTS = {
  players: 40,
  income: 20,
  agents: 15,
  tables: 15,
  joined: 5,
  cashouts: 5,
} as const;
export type HealthPart = keyof typeof HEALTH_WEIGHTS;

export interface HealthReadings {
  week: ClubWeek;
  inactive: number;
  total: number;
  agents: number;
  liveTables: number;
  joinedInMonth: number;
  cashoutsAsked: number;
  cashoutsPaid: number;
}

export function scoreClubHealth(r: HealthReadings) {
  const active = Math.max(0, r.total - r.inactive);
  const asked = r.total > 0 ? r.cashoutsAsked / r.total : 0;
  const cap = (value: number) => Math.round(Math.min(100, Math.max(0, value)));
  const parts: Record<HealthPart, number> = {
    players: cap(r.total > 0 ? (active / r.total) * 100 : 0),
    income: cap(r.week.income / 10),
    agents: cap(r.agents * 20),
    tables: cap(r.liveTables * 25),
    joined: cap(r.joinedInMonth * 10),
    // Some cash outs are healthy, none is quiet, and more than half the club is a run.
    cashouts: cap(
      asked > 0.5
        ? Math.max(20, 100 - asked * 100)
        : asked > 0
          ? asked * 200
          : r.total > 0
            ? 30
            : 50
    ),
  };
  const score = Math.round(
    (Object.keys(parts) as HealthPart[]).reduce(
      (all, part) => all + parts[part] * HEALTH_WEIGHTS[part],
      0
    ) / 100
  );
  const { income, incomeBefore } = r.week;
  const trend =
    income > incomeBefore * 1.1
      ? ('improving' as const)
      : income < incomeBefore * 0.9
        ? ('declining' as const)
        : ('stable' as const);
  return {
    score,
    parts,
    active,
    trend,
    color: score >= 70 ? 'green' : score >= 40 ? 'yellow' : 'red',
    status: score >= 70 ? 'Healthy' : score >= 40 ? 'Needs Attention' : 'Critical',
  };
}
