/**
 * THE CASH ROOM'S RESERVE IS COUNTED FROM TABLES, NEVER FROM A FLAT NUMBER
 * (Production Alerts 463839 and 463835, 2026-12-25).
 *
 * The free-horse picker subtracts this reserve from the horses it may offer a
 * Spin, a Heads-Up board or a tournament. From 2026-12-24 the reserve was
 * raised to a flat 2,500 between 19:45 and 22:30 Chicago. The fleet is 1,000
 * horses and 111 cash seats were taken, so 2,389 were held back out of about
 * 560 on shift: no horse-only ask could be answered for the whole window. On
 * its first night three Spins sat 25 to 75 minutes past their rung, and two
 * tournaments got no entry in the fifteen minutes before their start.
 *
 * So the reserve is what the live tables need and do not have: two seats per
 * ordinary cash table, plus each Lightning game's own floor (which already
 * rises in prime time). It has no other input, so it cannot outgrow the room.
 */

export interface CashRoomTable {
  id: string;
  cluster_id?: string | null;
}

export function cashRoomReserveSlots(input: {
  tables: readonly CashRoomTable[];
  /** Seats each Lightning game keeps, by cluster id. Empty when unread. */
  lightningFloors: ReadonlyMap<string, number>;
  floorPerTable: number;
  seated: number;
}): number {
  const { tables, lightningFloors, floorPerTable, seated } = input;
  let classicTables = 0;
  for (const t of tables) {
    if (!lightningFloors.has(String(t.cluster_id ?? ''))) classicTables++;
  }
  let wanted = classicTables * floorPerTable;
  for (const floor of lightningFloors.values()) wanted += floor;
  return Math.max(0, wanted - seated);
}

/**
 * What the reserve did to each horse-only ask that had a free horse to offer.
 * `withheld_all` on every ask is the 2026-12-25 fault: horses are free and no
 * event may have one. HorseReserveHoldsEveryFreeHorse reads these.
 */
export type HorseReserveOutcome = 'offered' | 'withheld_all';
const totals: Record<HorseReserveOutcome, number> = { offered: 0, withheld_all: 0 };

/** `free` = horses the ask could have used; `claimable` = those left after the reserve. */
export function recordHorseReserveAsk(free: number, claimable: number): void {
  if (!(free > 0)) return;
  totals[claimable > 0 ? 'offered' : 'withheld_all']++;
}

export function horseReserveTotals(): Readonly<Record<HorseReserveOutcome, number>> {
  return { ...totals };
}

/** Tests only: a fresh process has no history. */
export function resetHorseReserveTotalsForTests(): void {
  totals.offered = 0;
  totals.withheld_all = 0;
}

export type HorseRegisterEmptyReason =
  | 'reserve_held'
  | 'underrolled'
  | 'at_capacity'
  | 'backoff'
  | 'lane_excluded'
  | 'not_club_member';

const emptyRegisterTotals: Record<HorseRegisterEmptyReason, number> = {
  reserve_held: 0,
  underrolled: 0,
  at_capacity: 0,
  backoff: 0,
  lane_excluded: 0,
  not_club_member: 0,
};

export function recordHorseRegisterEmpty(reason: HorseRegisterEmptyReason): void {
  emptyRegisterTotals[reason]++;
}

export function horseRegisterEmptyTotals(): Readonly<Record<HorseRegisterEmptyReason, number>> {
  return { ...emptyRegisterTotals };
}

export function resetHorseRegisterEmptyTotalsForTests(): void {
  for (const key of Object.keys(emptyRegisterTotals) as HorseRegisterEmptyReason[]) {
    emptyRegisterTotals[key] = 0;
  }
}

export function horseReservePrometheusLines(): string[] {
  return [
    '# HELP poker_horse_reserve_asks_total Horse-only fill asks that had a free horse (label: outcome). offered = the cash-room reserve left at least one; withheld_all = it kept every one',
    '# TYPE poker_horse_reserve_asks_total counter',
    `poker_horse_reserve_asks_total{outcome="offered"} ${totals.offered}`,
    `poker_horse_reserve_asks_total{outcome="withheld_all"} ${totals.withheld_all}`,
    '# HELP poker_horse_register_empty_total Tournament horse registration asks that found zero candidates, labeled by the dominant exclusion bucket',
    '# TYPE poker_horse_register_empty_total counter',
    `poker_horse_register_empty_total{reason="reserve_held"} ${emptyRegisterTotals.reserve_held}`,
    `poker_horse_register_empty_total{reason="underrolled"} ${emptyRegisterTotals.underrolled}`,
    `poker_horse_register_empty_total{reason="at_capacity"} ${emptyRegisterTotals.at_capacity}`,
    `poker_horse_register_empty_total{reason="backoff"} ${emptyRegisterTotals.backoff}`,
    `poker_horse_register_empty_total{reason="lane_excluded"} ${emptyRegisterTotals.lane_excluded}`,
    `poker_horse_register_empty_total{reason="not_club_member"} ${emptyRegisterTotals.not_club_member}`,
  ];
}
