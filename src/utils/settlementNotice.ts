/**
 * What a player is told when a hand does not settle normally (2026-12-25).
 *
 * A hand the database can never accept used to get the same sentence as one
 * that was only slow, so a player saw a pot pushed and then their old stack
 * back with no reason given. The engine marks a hand void only when no later
 * engine can commit it; everything else keeps the "being verified" sentence.
 */
export interface SettlementNotice {
  /** One notice per hand and kind: a slow hand can still turn out to be void. */
  key: string;
  message: string;
}

export function settlementNotice(
  data: { reason?: string; hand_number?: number; voided?: boolean } | null | undefined,
  units: string
): SettlementNotice | null {
  if (data?.reason !== 'settlement_delayed' && data?.reason !== 'settlement_refused') return null;
  const hand = Number(data.hand_number ?? 0);
  if (data.voided === true) {
    return {
      key: hand > 0 ? `${hand}:void` : '',
      message: `This Hand Was Voided. Every Player Keeps The ${units} They Started It With.`,
    };
  }
  return {
    key: hand > 0 ? `${hand}:verifying` : '',
    message: `Hand Settlement Is Being Verified. Your ${units} Are Protected.`,
  };
}
