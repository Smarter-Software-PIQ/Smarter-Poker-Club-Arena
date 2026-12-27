/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  WHO MAY SQUEEZE (VIP all-in squeeze, Dan 2026-09-05)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Dan, verbatim: "THIS FEATURE SHOULD ONLY BE PRESENTED AS AN OPTION AND
 * DISPLAYED ON 'ALL INS' (BEFORE THE RIVER OBVIOUSLY) AND SHOULD NEVER APPEAR
 * ON RUN IT 2X OR 3X. AND THIS SHOULD BE A VIP GATED PERK AND 'TURNED ON' BY
 * DEFAULT. IF A NONE VIP MEMBER TRIES TO TURN IT ON THEY SHOULD BE INSTRUCTED
 * THAT THEY NEED A VIP CARD TO USE THIS FEATURE. AND ONLY TO THE USERS THAT
 * ARE 'ALL IN' THE BOARD AND RUN OUT SHOULD APPEAR 'NORMAL' AND NO DIFFERENT
 * FOR ANY OTHER USERS AT THE TABLE. IF ANY OTHER 'ALL IN PLAYERS' DON'T HAVE
 * VIP, OR HAVE IT 'TURNED OFF' IT SHOULD ONLY DISPLAY FOR THE USERS WHO HAVE
 * ACCESS TO IS, AND HAVE IT ENABLED."
 *
 * And, after the audit had wired the bomb pot's extra boards: "THIS ISN'T
 * ALLOWED ON BOMB POTS OR ANY RUN IT 2 OR 3 TIMES RUN OUTS."
 *
 * Every clause is one input below, and the answer is PER VIEWER: it is
 * computed on the client from what that client already knows about itself
 * and its own hand. Nothing is broadcast for it (a wire field naming who is
 * squeezing would tell the table who is a VIP), and nothing about the
 * server's run-out rhythm depends on it, so two all-in players - one with
 * the perk, one without - are dealt the same cards at the same instants and
 * each sees the right thing.
 *
 * "VIP card" is the membership itself: `is_vip` + `vip_tier` +
 * `vip_expires_at`, resolved only by src/utils/vipStatus.ts (docs/laws.d/
 * vip-is-not-a-ladder.md). There is no other rung to hold.
 */

import { allInEquityBoardKey, allInEquityHandMatches } from '../../lib/allInEquityDisplay';

/** Only the equity BEFORE the river can prove a player had no outs.
 * Exact raw shares include chops and eligible side pots. A rounded badge
 * or the final result would incorrectly skip a live player's last card. */
export function drawingDeadBeforeRiver(
  board: readonly unknown[],
  hand: number,
  userId: string | undefined | null,
  entries: readonly {
    userId: string;
    handNumber: number;
    boardKey: string;
    exact?: boolean;
    equity: number;
  }[]
): boolean {
  if (!userId || board.length !== 5) return false;
  const hero = entries.find((e) => e.userId === userId);
  if (!hero?.exact || hero.equity !== 0 || !allInEquityHandMatches(hand, hero.handNumber))
    return false;
  // A zero on the flop also proves there was no possible winning turn/river
  // pair when the detached turn calculation hasn't arrived.
  return [4, 3].some((n) => hero.boardKey === allInEquityBoardKey([board.slice(0, n)]));
}

export interface SqueezeEligibilityInput {
  readonly drawingDead?: boolean;
  /** The viewer is seated and their status this hand is all_in. */
  readonly heroAllIn: boolean;
  /**
   * The perk is open to the viewer: the VIP features are (useVIPStatus), or they
   * bought it for the session (hooks/useSqueezeSession).
   */
  readonly isVip: boolean;
  /** user_table_settings.all_in_squeeze, default true. */
  readonly settingOn: boolean;
  /** The hand is being run more than once (Run It Twice / three times). */
  readonly runItMultiple: boolean;
  /**
   * The hand is a bomb pot - single or multi board. Dan 2026-09-05, after the
   * audit had wired boards 2 and 3: "THIS ISN'T ALLOWED ON BOMB POTS OR ANY
   * RUN IT 2 OR 3 TIMES RUN OUTS." A bomb pot is not a squeeze hand at all.
   */
  readonly bombPot: boolean;
}

/** True when THIS viewer may squeeze the run-out cards of THIS hand. */
export function viewerMaySqueeze(i: SqueezeEligibilityInput): boolean {
  return !i.drawingDead && i.heroAllIn && i.isVip && i.settingOn && !i.runItMultiple && !i.bombPot;
}

/**
 * The board-level half of the same rule: a board that is one of several runs
 * never squeezes, whatever the viewer's standing. Kept separate from the
 * page-level check on purpose - the RIT boards are rendered by a different
 * branch of the felt that does not carry the page's eligibility at all, and a
 * rule that lives in one place is only enforced in one place.
 */
export function boardMaySqueeze(
  eligible: boolean | undefined,
  runs: number | undefined,
  boardIndex: number | undefined = 0
): boolean {
  // Board 1 of a single run, and nothing else: a second or third board is a
  // bomb pot or a re-run by definition, and neither squeezes (Dan 2026-09-05).
  return eligible === true && (runs ?? 1) === 1 && (boardIndex ?? 0) === 0;
}

/**
 * The upsell a non-VIP sees when they try to switch the perk on. Title Case
 * Every Word and no em dashes (CLAUDE.md 5.7); the Toast layer applies the
 * house transform again, which is a no-op on text already in it.
 */
export const ALL_IN_SQUEEZE_VIP_REQUIRED_MESSAGE =
  'You Need A VIP Card To Use The All In Squeeze. Visit The VIP Page To Get One.';

/** Both ways in, short enough for the toast, or null when there is no price to print. */
export function squeezeSessionOffer(diamonds: number): string | null {
  return diamonds > 0
    ? `The All In Squeeze Needs A VIP Card, Or ${diamonds} Diamonds A Session On The VIP Page.`
    : null;
}

type RunoutSeat = {
  status?: string;
  showCards?: boolean;
  holeCards?: readonly unknown[] | null;
};

/** projectHandState exposes opponents before showdown only once action is closed.
 * A short stack alone cannot start a squeeze while others can still bet. */
export function heroInTabledRunout(
  players: readonly (RunoutSeat | null | undefined)[],
  heroSeat: number
): boolean {
  const hero = players[heroSeat - 1];
  if (
    !hero ||
    !['active', 'all_in', 'disconnected'].includes(hero.status ?? '') ||
    !hero.holeCards?.length
  )
    return false;
  return players.some(
    (seat, index) =>
      index !== heroSeat - 1 &&
      seat?.showCards &&
      seat.holeCards?.length &&
      seat.status !== 'folded' &&
      (hero.status === 'all_in' || seat.status === 'all_in')
  );
}
