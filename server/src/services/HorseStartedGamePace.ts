/**
 * A GAME HORSES START FILLS WITHOUT THE FLEET'S OWN PACING (Dan 2026-12-18
 * 11:01 Chicago), verbatim:
 *
 *   "When a game is "first started" it can be created with up to 15 horses,
 *    the 2-4 minute rule is only in place when a human starts a game, and
 *    horses start...  change that law and logic now."
 *
 * The database half is migration 20261218170931
 * (public.fn_cash_horse_start_unpaced / public.fn_cash_horse_start_limit):
 * the seat door drops its arrival clocks for such a start and
 * fn_cash_hourly_table_admissions offers the fleet the whole table. This file
 * is the ENGINE half. The seeding walk in HorseFleetManager paced a game on
 * its own as well - the 1-2 per cycle trickle on a sparse table, one Horse a
 * cycle on a second table past its first two (owner request 2026-11-07), the
 * 40-75 s first-Horse hold and the 25-45 s opening stagger at a new table
 * (2026-12-13), and one new table a cycle across the floor (the engine's
 * copy of the database floor clock). Those paces now apply only to a game a person is at, or from
 * the sixteenth Horse; a game Horses start takes its first fifteen in one go,
 * inside every admission rule (seat ceiling, schedules, bankroll, roster,
 * policy, the fleet-wide budget and the database door), which this file does
 * not touch.
 *
 * Same definition as the SQL: the GAME is every open table of the table's
 * cluster (the table alone outside a cluster). It is Horse-started while no
 * person is seated at any of them, none of them is inside the departure dwell
 * after a person left, no person holds a chair there (a waiting-list offer a
 * person was notified of), and fewer than fifteen Horses are seated across
 * the game. Anything this file cannot read is answered as PACED: a census it
 * does not have, or a count that is not a number, keeps every existing pace.
 */

/** "IT CAN BE CREATED WITH UP TO 15 HORSES". Mirrors public.fn_cash_horse_start_limit(). */
export const HORSE_START_UNPACED_LIMIT = 15;

/** What the fleet knows about one game at the moment it seeds a table of it. */
export interface HorseStartedGameCensus {
  /** People (not Horses) seated at any open table of the game. */
  peopleSeated: number;
  /** Any open table of the game is inside the dwell after its last person left. */
  personInDepartureDwell: boolean;
  /** People holding a chair at the game (a notified waiting-list offer). */
  peopleHoldingChair: number;
  /** Horses seated across every open table of the game, including this cycle's. */
  horsesSeated: number;
}

const count = (n: unknown): number | null =>
  typeof n === 'number' && Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;

/**
 * True when the game is Horse-started and still under fifteen Horses: none of
 * the fleet's own arrival paces applies to its next Horse. Fails to `false`
 * (paced) on a missing census or any unreadable field.
 */
export function horseStartUnpaced(census: HorseStartedGameCensus | null | undefined): boolean {
  return horseStartUnpacedRoom(census) > 0;
}

/**
 * How many more Horses the game may take with no pace this cycle: fifteen
 * minus the Horses already seated, or 0 when a person is at the game (seated,
 * in the departure dwell, or holding a chair) or anything is unreadable.
 */
export function horseStartUnpacedRoom(census: HorseStartedGameCensus | null | undefined): number {
  if (!census) return 0;
  const people = count(census.peopleSeated);
  const holding = count(census.peopleHoldingChair);
  const horses = count(census.horsesSeated);
  if (people === null || holding === null || horses === null) return 0;
  if (people > 0 || holding > 0) return 0;
  if (census.personInDepartureDwell !== false) return 0;
  return Math.max(0, HORSE_START_UNPACED_LIMIT - horses);
}

/**
 * The seats one table takes this cycle once the fleet's arrival paces have
 * had their say. `wanted` is the table's need BEFORE any pace (already inside
 * the seat target, the policy's per-table cap and the chairs that exist);
 * `paced` is what the paces left. A Horse-started game takes up to its
 * unpaced room of `wanted` at once; past the fifteenth Horse, or with a
 * person at the game, the paced answer stands exactly as it was. Never more
 * than max(wanted, paced): the paces only ever LOWERED a need, and the one
 * rule that raises it (two to make a cluster table dealable) is kept.
 */
export function horseStartPacedSeats(args: {
  wanted: number;
  paced: number;
  census: HorseStartedGameCensus | null | undefined;
}): number {
  const paced = count(args.paced) ?? 0;
  const wanted = count(args.wanted) ?? 0;
  const room = horseStartUnpacedRoom(args.census);
  if (room === 0) return paced;
  return Math.max(paced, Math.min(wanted, room));
}

/** The game a table belongs to, as the SQL counts it: its cluster, or the table alone. */
export function horseStartGameKey(table: {
  id: string | number;
  cluster_id?: string | number | null;
}): string {
  return table.cluster_id ? `cluster:${String(table.cluster_id)}` : `table:${String(table.id)}`;
}

export interface HorseStartCensusTable {
  id: string | number;
  cluster_id?: string | number | null;
  lifecycle?: string | null;
  is_spins?: boolean | null;
}

/**
 * One census per game, from the cycle's own snapshot. Closed tables are not
 * part of a game (the SQL reads open tables only); a Spin table is never a
 * Horse-started cash game, so its game gets no census and stays paced.
 */
export function horseStartedGameCensuses<T extends HorseStartCensusTable>(args: {
  tables: ReadonlyArray<T>;
  seatedUserIdsAt: (table: T) => ReadonlyArray<string>;
  isHorse: (userId: string) => boolean;
  inDepartureDwell: (table: T) => boolean;
  peopleHoldingChairAt: (table: T) => number;
}): Map<string, HorseStartedGameCensus> {
  const out = new Map<string, HorseStartedGameCensus>();
  const spinGames = new Set<string>();
  for (const table of args.tables) {
    if (!table) continue;
    const key = horseStartGameKey(table);
    if (table.is_spins) {
      spinGames.add(key);
      continue;
    }
    if (table.lifecycle === 'closed') continue;
    const census = out.get(key) ?? {
      peopleSeated: 0,
      personInDepartureDwell: false,
      peopleHoldingChair: 0,
      horsesSeated: 0,
    };
    for (const userId of args.seatedUserIdsAt(table)) {
      if (!userId) continue;
      if (args.isHorse(String(userId))) census.horsesSeated++;
      else census.peopleSeated++;
    }
    if (args.inDepartureDwell(table)) census.personInDepartureDwell = true;
    const holding = count(args.peopleHoldingChairAt(table));
    /* An unreadable hold count is a person we cannot rule out: paced. */
    census.peopleHoldingChair += holding === null ? 1 : holding;
    out.set(key, census);
  }
  for (const key of spinGames) out.delete(key);
  return out;
}

/** A Horse just sat at a table of this game: the fifteen counts it in the same cycle. */
export function noteHorseStartSeated(
  censuses: Map<string, HorseStartedGameCensus>,
  table: { id: string | number; cluster_id?: string | number | null }
): void {
  const census = censuses.get(horseStartGameKey(table));
  if (census) census.horsesSeated++;
}
