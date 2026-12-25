/**
 * WHICH OPPONENTS A DECISION RECORD COUNTS (2026-12-25, PLO lead-26 worker memfix34). RECORD ONLY: never read to decide.
 *
 * The decision record's `or` lists [seat, hands held] for every opponent still in the hand. Until this file the two
 * readers (opponentRecordSizesBySeat, HorseObserverReads.heldRecords) each left out every seat flagged `is_sitting_out`.
 * That flag does not mean "not in the hand": a cash seat blinded off after leaving in profit, a seat sat out by missed
 * turns and a tournament seat whose player is away are all DEALT IN, hold cards, are checked and folded by the engine
 * and can win the pot at showdown. Heads-up against such a seat the list was empty and the record stored no `or`
 * (docs/horse-root-causes.d/a-dealt-opponent-who-sat-out-was-left-out-of-the-count.md).
 *
 * THE RULE. The public dealt census (`gameState.dealtSeatIds`: the seats that were dealt cards; the table engine and
 * the Lightning host always send it) says who is in the hand: a dealt seat that has not folded is counted, whatever
 * its sit-out flag. A state with no census (a unit fixture, an old replay) keeps the old reading: a sat-out seat is
 * left out, because without the census nothing says it holds cards.
 */
export interface CountedSeatLike {
  user_id?: unknown;
  seat?: unknown;
  is_folded?: unknown;
  is_sitting_out?: unknown;
}

/** The opponents of `heroId` a decision record counts, in the order of `players`. Total: never throws. */
export function countedOpponentSeats(
  players: unknown,
  heroId: unknown,
  dealtSeatIds: unknown
): Array<{ seat: number; userId: string }> {
  const out: Array<{ seat: number; userId: string }> = [];
  if (!Array.isArray(players)) return out;
  const dealt =
    Array.isArray(dealtSeatIds) && dealtSeatIds.length > 0 ? new Set<unknown>(dealtSeatIds) : null;
  for (const p of players as Array<CountedSeatLike | null>) {
    if (!p || typeof p.user_id !== 'string' || p.user_id === heroId) continue;
    if (p.is_folded === true || typeof p.seat !== 'number') continue;
    if (dealt ? !dealt.has(p.seat) : p.is_sitting_out === true) continue;
    out.push({ seat: p.seat, userId: p.user_id });
  }
  return out;
}
