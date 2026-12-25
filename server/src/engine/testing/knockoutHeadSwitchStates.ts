/**
 * The switch states a knockout-head law states for itself (lane lead-25 worker records27, 2026-12-24).
 *
 * Four options can own the head of a covered all-in player, and at most one of them acts on a decision: where
 * holdemTournamentKnockoutHeadIsExactAndTheJamIsReadByRole is on, its three predecessors are read as off. Their laws run
 * HorseLogic.decide on the production switch snapshot (docs/horse-option-switch-state.json), and until 2026-12-24 they
 * took the state of these four options from that file too. The file is a record of the owner's live switches: it changed
 * when the successor was switched on (audit 297), and the records commit alone then failed 18 tests in five laws. An
 * "option off" arm was no longer off, and a predecessor "on" arm was read as off, as designed.
 *
 * So a law of this family names the state of all four options in every decision it runs. The rest of the snapshot stays
 * the live one. Each law also proves it: it replaces the four rows of the snapshot with every-on and with every-off
 * (liveFileHolding) and its stated arms decide the same.
 */
export const KNOCKOUT_HEAD_OWNER_OPTIONS = [
  'holdemTournamentAllInPriceCountsTheBounty',
  'holdemTournamentBountyHeadIsPricedOnTheCommittedPool',
  'holdemTournamentBountyHeadIsPricedOnTheDueAddOnPool',
  'holdemTournamentKnockoutHeadIsExactAndTheJamIsReadByRole',
] as const;
export type KnockoutHeadOwnerOption = (typeof KNOCKOUT_HEAD_OWNER_OPTIONS)[number];

/** Every head owner off: the base of each arm, under whatever the arm then turns on. */
export const KNOCKOUT_HEAD_OWNERS_OFF: Readonly<Record<KnockoutHeadOwnerOption, false>> =
  Object.freeze({
    holdemTournamentAllInPriceCountsTheBounty: false,
    holdemTournamentBountyHeadIsPricedOnTheCommittedPool: false,
    holdemTournamentBountyHeadIsPricedOnTheDueAddOnPool: false,
    holdemTournamentKnockoutHeadIsExactAndTheJamIsReadByRole: false,
  });

/** The decide options a live switch file would give if it held every head owner at `state`. */
export function liveFileHolding(
  live: Record<string, unknown>,
  state: boolean
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...live };
  for (const option of KNOCKOUT_HEAD_OWNER_OPTIONS) out[option] = state;
  return out;
}
