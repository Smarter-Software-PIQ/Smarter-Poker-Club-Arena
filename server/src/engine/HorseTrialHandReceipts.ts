/**
 * THE TRIAL'S ONE ROW PER HAND, HAND SIDE (2026-12-03, PLO-OWNER lead-14 worker TRIAL; one row per hand, luck removed
 * and Horse-only hands since 2026-12-25; HorseOptionTrial.ts).
 *
 * A worker's reply carries one trial receipt for a decision inside a running trial (the option's state in the hand, the
 * verdict with and without the flip: action kinds only). The table keeps ONE of them per hand: the hand's FIRST accepted
 * decision whose verdict differs between the option's two states, in treated and untreated hands alike. Up to that
 * decision both kinds of hand are played the same way, so it is the only decision a comparison can start from: a later
 * changed one exists only because of what the first one did, and a decision the option does not change says nothing.
 *
 * With it, public facts read at that moment: the action's ordinal, the chips the hand's Horses had put in, the deciding
 * Horse's own chips in, and whether a person was still in the hand. After the hand is saved the row is written to
 * public.ca_horse_trial_receipts (services/HorseTrialReceipts.ts):
 *   ground `person`  a person was still in: the outcome is the hand's Horses' summed net from the decision on;
 *   ground `horse`   only Horses were left (or no person was dealt in): what one Horse wins another loses, so the
 *                    outcome is the deciding Horse's own net from the decision on. These rows may stop a trial for
 *                    harm; they never pass an option.
 * from_node_chips is that net in chips; luck_free_chips is the same with the all-in runout replaced by the equity the
 * hand's own facts recorded when the money went in (net -> ev_net). When that cannot be read luck_free_chips is the
 * plain net and luck_removed is false: a row is never dropped for it, which would depend on how the hand went.
 * No card, equity, seat or person id reaches a row. Nothing here is read to decide or to act.
 */
import {
  OPTION_TRIAL_HAND_GAMES,
  OPTION_TRIAL_KINDS,
  optionTrialReceiptChanged,
  type OptionTrialHandGame,
  type OptionTrialKind,
  type OptionTrialReceipt,
} from './HorseOptionTrial.js';

/** The public facts of the moment the decision was accepted. */
export interface TrialNode {
  /** Index of the accepted action in the hand's full action list. */
  readonly actionOrdinal: number;
  /** Chips the hand's Horses had put in before the action (blinds and antes included). */
  readonly horseInvestedBefore: number;
  /** The deciding Horse (kept in memory for its own net; never written). */
  readonly decidingUserId: string;
  /** Chips the deciding Horse had put in before the action. */
  readonly ownInvestedBefore: number;
  /** A person dealt into the hand had not folded. */
  readonly personLive: boolean;
}
export interface HandTrialReceipt extends OptionTrialReceipt, TrialNode {}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PLAIN = /^[A-Za-z][A-Za-z0-9]{0,62}$/;
const KINDS: ReadonlySet<string> = new Set<string>([...OPTION_TRIAL_KINDS, 'other']);

/** A reply's receipt rebuilt from its closed fields, or null when it is not exactly one. Never throws. */
export function trialReceiptFrom(value: unknown): OptionTrialReceipt | null {
  try {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const v = value as Record<string, unknown>;
    if (
      typeof v.trialId !== 'string' ||
      !UUID.test(v.trialId) ||
      typeof v.option !== 'string' ||
      !PLAIN.test(v.option) ||
      (v.arm !== 'on' && v.arm !== 'off') ||
      typeof v.treated !== 'boolean' ||
      !(OPTION_TRIAL_HAND_GAMES as readonly unknown[]).includes(v.game) ||
      typeof v.before !== 'string' ||
      !KINDS.has(v.before) ||
      typeof v.after !== 'string' ||
      !KINDS.has(v.after) ||
      typeof v.sizeChanged !== 'boolean' ||
      typeof v.applied !== 'boolean' ||
      (v.applied && !v.treated) ||
      typeof v.unread !== 'boolean'
    )
      return null;
    return {
      trialId: v.trialId,
      option: v.option,
      arm: v.arm,
      treated: v.treated,
      game: v.game as OptionTrialHandGame,
      before: v.before as OptionTrialKind,
      after: v.after as OptionTrialKind,
      sizeChanged: v.sizeChanged,
      applied: v.applied,
      unread: v.unread,
    };
  } catch {
    return null;
  }
}

/**
 * The state a trial gave `option` in this decision, or null when no trial acted on it. For a reader of the decision
 * on the main thread that must follow what the Horse acted on.
 */
export function trialStateActedOn(receipt: unknown, option: string): 'on' | 'off' | null {
  const r = trialReceiptFrom(receipt);
  return r && r.applied && r.option === option ? r.arm : null;
}

/**
 * THE SECOND LOOK (2026-12-25). A decision that was looked at twice leaves ONE receipt, chosen by a rule that is the
 * same in treated and untreated hands: the fast look's when the option changed that look, else the second look's when
 * the option changed that one, whether or not the second answer was then acted on (acting on it is what differs between
 * the hands). `applied` says what the Horse acted on: the second look's when its answer replaced the fast one. Before
 * this, a replaced decision kept the fast look's receipt, so a change only the deeper look made was never seen, and the
 * main thread read the state of an answer nobody acted on.
 */
export function trialReceiptAfterSecondLook(
  fast: unknown,
  deep: unknown,
  replaced: boolean
): OptionTrialReceipt | undefined {
  const f = trialReceiptFrom(fast);
  const read = trialReceiptFrom(deep);
  // a trial that began or ended between the two looks is not the hand's
  const d = f && read && read.trialId === f.trialId && read.treated === f.treated ? read : null;
  if (!f) return undefined;
  const kept = !optionTrialReceiptChanged(f) && d && optionTrialReceiptChanged(d) ? d : f;
  return { ...kept, applied: replaced ? d?.applied === true : f.applied };
}

/** The node of one decision, from the table's own state just before the action. Null when it cannot be read. */
export function trialNodeOf(
  decidingUserId: string,
  actionOrdinal: number,
  players: ReadonlyArray<{
    user_id: string;
    totalInvested?: unknown;
    is_folded?: unknown;
    is_sitting_out?: unknown;
  }>,
  horseIds: ReadonlySet<string>
): TrialNode | null {
  try {
    const invested = new Map(players.map((p) => [p.user_id, Number(p.totalInvested) || 0]));
    if (!invested.has(decidingUserId)) return null;
    return {
      actionOrdinal,
      horseInvestedBefore: horsesInvested(invested, horseIds),
      decidingUserId,
      ownInvestedBefore: invested.get(decidingUserId)!,
      personLive: players.some(
        (p) =>
          !horseIds.has(p.user_id) &&
          p.is_folded !== true &&
          // a seat sitting out was not dealt in, unless its chips are in the pot
          (p.is_sitting_out !== true || (Number(p.totalInvested) || 0) > 0)
      ),
    };
  } catch {
    return null;
  }
}

const readable = (v: number): boolean => Number.isFinite(v) && v >= 0;

/**
 * Keeps an accepted decision's receipt with its node when it is the hand's first changed decision of that trial.
 * Total: an unchanged, unread, later or malformed one is dropped.
 */
export function noteHandTrialReceipt(
  list: HandTrialReceipt[],
  receipt: unknown,
  node: TrialNode | null
): void {
  try {
    const r = trialReceiptFrom(receipt);
    if (!r || !node || !optionTrialReceiptChanged(r)) return;
    if (list.some((x) => x.trialId === r.trialId)) return;
    if (!Number.isSafeInteger(node.actionOrdinal) || node.actionOrdinal < 0) return;
    if (!readable(node.horseInvestedBefore) || !readable(node.ownInvestedBefore)) return;
    if (typeof node.decidingUserId !== 'string' || typeof node.personLive !== 'boolean') return;
    list.push({
      ...r,
      actionOrdinal: node.actionOrdinal,
      horseInvestedBefore: node.horseInvestedBefore,
      decidingUserId: node.decidingUserId,
      ownInvestedBefore: node.ownInvestedBefore,
      personLive: node.personLive,
    });
  } catch {
    /* evidence only */
  }
}

/** Chips the listed Horses have put in so far (a missing entry is 0). */
export function horsesInvested(
  contributions: ReadonlyMap<string, number>,
  horseIds: Iterable<string>
): number {
  let sum = 0;
  for (const id of horseIds) {
    const v = Number(contributions.get(id) ?? 0);
    if (Number.isFinite(v)) sum += v;
  }
  return sum;
}

export interface TrialReceiptRow {
  hand_id: string;
  trial_id: string;
  option: string;
  arm: 'on' | 'off';
  game: OptionTrialHandGame;
  ground: 'person' | 'horse';
  action_ordinal: number;
  verdict_before: string;
  verdict_after: string;
  size_changed: boolean;
  applied: boolean;
  unread: boolean;
  from_node_chips: number;
  luck_free_chips: number;
  luck_removed: boolean;
  big_blind: number;
}

const cents = (v: number): number => Math.round(v * 100) / 100;

/**
 * Sum over `ids` of ev_net - net from the hand's own accepted facts, or null when it cannot be known for every one of
 * them (no fact, or an all-in whose equity was not recorded). A player with no all-in runout has ev_net = net.
 */
function runoutLuck(facts: unknown, ids: readonly string[]): number | null {
  if (!Array.isArray(facts)) return null;
  const byUser = new Map<unknown, Record<string, unknown>>();
  for (const f of facts)
    if (f && typeof f === 'object') byUser.set((f as { user_id?: unknown }).user_id, f);
  let sum = 0;
  for (const id of ids) {
    const f = byUser.get(id);
    if (!f || typeof f.net !== 'number' || typeof f.ev_net !== 'number') return null;
    const wentToARunout = f.all_in_equity_owed === true || typeof f.all_in_equity === 'number';
    if (wentToARunout && typeof f.ev_returned !== 'number') return null;
    const d = f.ev_net - f.net;
    if (!Number.isFinite(d)) return null;
    sum += d;
  }
  return sum;
}

/**
 * The rows of one saved hand (one per trial, so one). `paid`: each player's total paid from the pots (hand_history
 * winners), `contributions`: each player's total put in over the hand (blinds and antes included), `roster`: who is a
 * Horse, `facts`: the hand's accepted per-player facts (net, ev_net). Empty when the hand has no receipt or numbers
 * that cannot be read.
 */
export function trialReceiptRows(
  handId: string,
  receipts: readonly HandTrialReceipt[] | null | undefined,
  hand: {
    paid: ReadonlyArray<{ userId: string; amount: number }>;
    contributions: ReadonlyMap<string, number> | null | undefined;
    roster: ReadonlyArray<{ userId: string; isHorse: boolean }> | null | undefined;
    facts?: unknown;
    bigBlind: number;
  }
): TrialReceiptRow[] {
  try {
    if (typeof handId !== 'string' || !UUID.test(handId.toLowerCase())) return [];
    if (!receipts?.length || !hand.contributions || !hand.roster) return [];
    const horses = hand.roster.filter((p) => p.isHorse === true).map((p) => p.userId);
    const bb = Number(hand.bigBlind);
    if (horses.length === 0 || !(bb > 0)) return [];
    const contributions = hand.contributions;
    const seen = new Set<string>();
    const rows: TrialReceiptRow[] = [];
    for (const r of receipts) {
      if (seen.has(r.trialId) || !horses.includes(r.decidingUserId)) continue;
      seen.add(r.trialId);
      const counted = r.personLive ? horses : [r.decidingUserId];
      let paid = 0;
      for (const w of hand.paid)
        if (counted.includes(w.userId) && Number.isFinite(Number(w.amount)))
          paid += Number(w.amount);
      const before = r.personLive ? r.horseInvestedBefore : r.ownInvestedBefore;
      const fromNode = paid - horsesInvested(contributions, counted) + before;
      if (!Number.isFinite(fromNode)) continue;
      // a Horse that never put a chip in has no fact and no luck; asking for its fact would lose the whole hand's
      const inThePot = counted.filter(
        (id) => (Number(contributions.get(id)) || 0) > 0 || hand.paid.some((w) => w.userId === id)
      );
      const luck = runoutLuck(hand.facts, inThePot);
      rows.push({
        hand_id: handId.toLowerCase(),
        trial_id: r.trialId,
        option: r.option,
        arm: r.arm,
        game: r.game,
        ground: r.personLive ? 'person' : 'horse',
        action_ordinal: r.actionOrdinal,
        verdict_before: r.before,
        verdict_after: r.after,
        size_changed: r.sizeChanged,
        applied: r.applied,
        unread: r.unread,
        from_node_chips: cents(fromNode),
        luck_free_chips: cents(fromNode + (luck ?? 0)),
        luck_removed: luck !== null,
        big_blind: bb,
      });
    }
    return rows;
  } catch {
    return [];
  }
}
