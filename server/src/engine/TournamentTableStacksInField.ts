/**
 * THE TABLE'S OWN STACKS GO INTO THE FIELD (nashfin3 for lead-28, 2026-12-28).
 *
 * A tournament decision prices a bust on the whole field: every stack left, the players left and the prizes. The field
 * is read from the database at most every 20 seconds, so for a while after each hand it still holds this table as it
 * was BEFORE that hand. Measured on 15,637 recorded decisions (Dec 26 and 27): one decision in four near the money or
 * in it read its opponents at an old stack, and in 2.6% a player who had just gone out here was still counted, so the
 * prize arbiter refused to price at all.
 *
 * The table knows better. It knows every dealt player's chips now, and how the hands it settled ended. This function
 * puts that knowledge into the snapshot, once, before any reader:
 *   - by PLAYER ID, never by seat and never by a closest value;
 *   - all or nothing: the field's total must agree to the chip with the snapshot's, or the snapshot goes on unchanged
 *     (chips bought, a player from another table, a player the snapshot does not know: refused, as before);
 *   - the players left and what follows from them move only with the names taken out, by the same rules the loader's
 *     deriveContext applies (aTournamentFieldHoldsTheTablesOwnStacks.law.test.ts proves the two equal).
 *
 * Public facts only: stacks, chips put in and the end stacks of settled hands. It does not know or ask who is a Horse.
 * Pure: the snapshot it is given is never written to.
 */
import type { TournamentBrainContext } from '../services/TournamentBrainContext.js';

const EPS = 0.005;

/** The mark a decision's context and its record carry (`tableStacksInField`). Absent: the context was not complete. */
export const TABLE_STACKS_IN_FIELD = Object.freeze({
  already_right: 0,
  corrected: 1,
  // every code from 2 on: the snapshot went on unchanged, for the reason named
  player_not_in_feed: 2,
  total_differs: 3,
  bust_may_buy_back: 4,
  feed_not_by_name: 5,
  hand_for_hand_line_unknown: 6,
} as const);
export type TableStacksInFieldOutcome = keyof typeof TABLE_STACKS_IN_FIELD;

/** One player in one hand this table settled: his chips when it was dealt and when it was settled. */
export interface SettledTableStack {
  readonly userId: string;
  readonly dealt: number;
  readonly end: number;
}
/** The hands kept: a snapshot is at most some tens of seconds old, and a hand lasts longer than ten. */
export const SETTLED_TABLE_HANDS_KEPT = 4;

/** The settled hands with one more, oldest first, a hand number kept once. Pure. */
export function withSettledTableHand(
  hands: ReadonlyArray<{ handNumber: number; stacks: readonly SettledTableStack[] }>,
  hand: { handNumber: number; stacks: readonly SettledTableStack[] }
): Array<{ handNumber: number; stacks: readonly SettledTableStack[] }> {
  return [...hands.filter((h) => h.handNumber !== hand.handNumber), hand]
    .sort((a, b) => a.handNumber - b.handNumber)
    .slice(-SETTLED_TABLE_HANDS_KEPT);
}

type FieldContext = Pick<
  TournamentBrainContext,
  | 'format'
  | 'satellite'
  | 'stacks'
  | 'stackByUser'
  | 'playersLeft'
  | 'spotsPaid'
  | 'seatsPerTable'
  | 'inMoney'
  | 'nearBubble'
  | 'finalTable'
  | 'handForHandExpected'
  | 'avgStackChips'
  | 'medianStackChips'
  | 'payoutPct'
  | 'rebuyOpen'
  | 'reentryOpen'
>;

const bubbleLine = (spotsPaid: number): number =>
  Math.max(spotsPaid + 1, Math.ceil(spotsPaid * 1.15));

/**
 * What deriveContext says of a field of `playersLeft`, from the snapshot of a larger or equal field of the same event.
 * Null when a satellite's hand-for-hand line cannot be told from the snapshot (the line itself is not on it).
 */
export function stageAtPlayersLeft(
  ctx: FieldContext,
  playersLeft: number
): Pick<FieldContext, 'inMoney' | 'nearBubble' | 'finalTable' | 'handForHandExpected'> | null {
  const { spotsPaid, seatsPerTable } = ctx;
  const inMoney = spotsPaid > 0 && playersLeft > 0 && playersLeft <= spotsPaid;
  const mtt = ctx.format === 'mtt';
  let handForHandExpected = false;
  if (mtt && playersLeft > seatsPerTable) {
    if (!ctx.satellite) handForHandExpected = playersLeft === spotsPaid + 1;
    else if (playersLeft > spotsPaid) {
      // the line lies between the places paid (always hand for hand one off them) and the end of the award plan
      if (ctx.handForHandExpected || playersLeft === spotsPaid + 1) handForHandExpected = true;
      else if (playersLeft === ctx.playersLeft) handForHandExpected = false;
      else if (playersLeft <= ctx.payoutPct.length + 1) return null;
    }
  }
  return {
    inMoney,
    nearBubble: spotsPaid > 0 && !inMoney && playersLeft <= bubbleLine(spotsPaid),
    finalTable: mtt && playersLeft >= 2 && playersLeft <= seatsPerTable,
    handForHandExpected,
  };
}

/**
 * The snapshot with this table's own stacks in it, and what was done. `context` is the SAME object unless the outcome
 * is `corrected`. `dealt`: every player dealt into this hand, his chips behind and put in (constant within a hand).
 * `settled`: the hands this table settled, oldest first.
 */
export function withTableStacksInField<T extends FieldContext>(
  ctx: T,
  dealt: ReadonlyArray<{ user_id: string; stack: number; totalInvested: number }>,
  settled: ReadonlyArray<{ stacks: readonly SettledTableStack[] }>
): { context: T; outcome: TableStacksInFieldOutcome } {
  const feed = ctx.stackByUser;
  const same = (outcome: TableStacksInFieldOutcome) => ({ context: ctx, outcome });
  const next = new Map<string, number>();
  let delta = 0;
  let removed = 0;
  const here = new Set<string>();
  for (const p of dealt) {
    here.add(p.user_id);
    const held = Object.hasOwn(feed, p.user_id) ? feed[p.user_id] : 0;
    const now = Math.max(0, Number(p.stack) || 0) + Math.max(0, Number(p.totalInvested) || 0);
    if (!(held > 0) || !(now > 0)) return same('player_not_in_feed');
    if (Math.abs(now - held) > EPS) next.set(p.user_id, now);
    delta += now - held;
  }
  // The players of the settled hands who are not dealt in now. The snapshot's figure is carried forward through the
  // hands it does not hold: a figure that is not his stack at the start of one of them is newer, and stays.
  const gone = new Map<string, number>();
  for (const hand of settled)
    for (const s of hand.stacks) {
      if (here.has(s.userId) || !Object.hasOwn(feed, s.userId)) continue;
      const held = gone.get(s.userId) ?? feed[s.userId];
      if (held > 0 && Math.abs(held - s.dealt) <= EPS) gone.set(s.userId, Math.max(0, s.end));
    }
  for (const [userId, end] of gone) {
    if (Math.abs(end - feed[userId]) <= EPS) continue;
    next.set(userId, end <= EPS ? 0 : end);
    delta += (end <= EPS ? 0 : end) - feed[userId];
    if (end <= EPS) removed += 1;
  }
  if (Math.abs(delta) > EPS) return same('total_differs');
  if (next.size === 0) return same('already_right');

  const names = Object.keys(feed);
  if (names.length !== ctx.stacks.length || names.length !== ctx.playersLeft)
    return same('feed_not_by_name');
  const playersLeft = ctx.playersLeft - removed;
  // A bust that can still be bought back is not settled where one seat moves the money: deriveContext's own rule.
  if (
    removed > 0 &&
    (ctx.rebuyOpen || ctx.reentryOpen) &&
    (ctx.satellite ||
      ctx.spotsPaid <= 0 ||
      playersLeft <= ctx.seatsPerTable ||
      playersLeft <= bubbleLine(ctx.spotsPaid))
  )
    return same('bust_may_buy_back');
  const stage = stageAtPlayersLeft(ctx, playersLeft);
  if (!stage) return same('hand_for_hand_line_unknown');

  const stackByUser: Record<string, number> = {};
  const stacks: number[] = [];
  for (const userId of names) {
    const chips = next.get(userId) ?? feed[userId];
    if (!(chips > 0)) continue;
    stackByUser[userId] = chips;
    stacks.push(chips);
  }
  stacks.sort((a, b) => b - a);
  const mid = Math.floor(stacks.length / 2);
  return {
    context: {
      ...ctx,
      ...stage,
      stackByUser,
      stacks,
      playersLeft,
      avgStackChips: (ctx.avgStackChips * ctx.playersLeft) / playersLeft,
      medianStackChips: stacks.length % 2 === 1 ? stacks[mid] : (stacks[mid - 1] + stacks[mid]) / 2,
    },
    outcome: 'corrected',
  };
}

/** Decisions per alert window, and the share left as read above which the window is reported. Dec 26 and 27, recorded
 *  decisions put through this function: 177 of 15,637 (1.1%) are left, nearly all a player who has just sat down. */
export const TABLE_STACKS_ALERT_WINDOW = 5000;
export const TABLE_STACKS_ALERT_SHARE = 0.02;

/** A full window with too many fields left as read: the share, and how many for each reason. */
export interface TableStacksRefusals {
  readonly share: number;
  readonly decisions: number;
  readonly byReason: Readonly<Partial<Record<TableStacksInFieldOutcome, number>>>;
}

/** Counts outcomes; answers when a full window ends above the line, else null. */
export function tableStacksRefusalWatch(): (
  outcome: TableStacksInFieldOutcome
) => TableStacksRefusals | null {
  let decisions = 0;
  let refused = 0;
  let byReason: Partial<Record<TableStacksInFieldOutcome, number>> = {};
  return (outcome) => {
    decisions += 1;
    if (TABLE_STACKS_IN_FIELD[outcome] >= 2) {
      refused += 1;
      byReason[outcome] = (byReason[outcome] ?? 0) + 1;
    }
    if (decisions < TABLE_STACKS_ALERT_WINDOW) return null;
    const window = { share: refused / decisions, decisions, byReason };
    decisions = 0;
    refused = 0;
    byReason = {};
    return window.share > TABLE_STACKS_ALERT_SHARE ? window : null;
  };
}
