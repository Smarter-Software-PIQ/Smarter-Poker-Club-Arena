/**
 * Pure visibility predicate for the quiet on-felt "Waiting For Players" notice
 * shown when Hero is seated solo at a cash table while other players join
 * (40–75s organic horse pacing).
 *
 * Extracted as a pure function so every guard (ready-player count, Lightning
 * anchor/handoff exclusions, DisconnectToast / TableConnectionBanner overlap
 * suppression, multi-table `isActive` tab focus, and post-showdown hold) is
 * directly unit-tested and cannot drift across concurrent PRs.
 */

/**
 * What the wait is for (2026-12-25). "Waiting For Players" alone did not say
 * that the seat was taken or that dealing starts by itself: 17 promo players
 * left their first table, most inside a minute, before an opponent had time to
 * sit. It promises no time, because the wait depends on another player.
 */
export const CASH_SOLO_WAITING_DETAIL =
  'You Are Seated. Dealing Starts As Soon As Another Player Joins.';

export interface CashWaitingSeatLike {
  status?: string | null;
  stack?: number | null;
  seatArrival?: string | null;
}

export interface CashSoloWaitingNoticeInput {
  isActive: boolean;
  seatFirstBuyIn: boolean;
  isTournament: boolean;
  hasLightningRoom: boolean;
  lightningStartingHere: boolean;
  anchorLightningClusterId?: string | null;
  lightningHandoffJoining?: boolean;
  lightningHandoffReady?: boolean;
  dealingHaltedReason?: string | null;
  heroSeat: number;
  heroIsSittingOut: boolean;
  heroDisplayStack: number;
  heroSeatArrival?: string | null;
  isHandInProgress: boolean;
  winnerBandActive: boolean;
  communityCardCount: number;
  players: readonly (CashWaitingSeatLike | null | undefined)[];
  engineWsStatus: string;
  disconnectToastVisible: boolean;
}

/**
 * Counts seated cash players who are actually eligible to be dealt a hand:
 * funded (`stack > 0`), committed (`seatArrival !== 'buying_in'`), and neither
 * `sitting_out` nor `away`. A disconnected player mid-hand is still seated
 * until the engine folds/sits them out, whereas a `sitting_out` or busted
 * opponent cannot start a new hand with Hero.
 */
export function countReadyCashPlayers(
  players: readonly (CashWaitingSeatLike | null | undefined)[]
): number {
  let ready = 0;
  for (const player of players) {
    if (!player) continue;
    if (player.status === 'sitting_out' || player.status === 'away') continue;
    if (player.seatArrival === 'buying_in') continue;
    if (Number(player.stack ?? 0) <= 0) continue;
    ready += 1;
  }
  return ready;
}

export function shouldShowCashSoloWaitingNotice(input: CashSoloWaitingNoticeInput): boolean {
  if (!input.isActive) return false;
  if (input.seatFirstBuyIn || input.isTournament) return false;
  if (
    input.hasLightningRoom ||
    input.lightningStartingHere ||
    !!input.anchorLightningClusterId ||
    !!input.lightningHandoffJoining ||
    !!input.lightningHandoffReady ||
    !!input.dealingHaltedReason
  ) {
    return false;
  }
  if (input.heroSeat <= 0 || input.heroIsSittingOut) return false;
  if (input.heroDisplayStack <= 0 || input.heroSeatArrival === 'buying_in') return false;
  if (input.isHandInProgress || input.winnerBandActive || input.communityCardCount > 0) {
    return false;
  }
  if (input.engineWsStatus !== 'connected') return false;
  if (input.disconnectToastVisible) return false;
  return countReadyCashPlayers(input.players) < 2;
}
