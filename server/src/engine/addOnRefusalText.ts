/**
 * What a player is told when the wallet refuses a top-up. "Insufficient wallet
 * balance" is wrong for a player whose wallet is full of promo chips this table
 * may not take, so the database's own words for that case are passed on
 * (Dan 2026-12-25). Any other text stays ours.
 */
export function addOnRefusalText(databaseMessage: string): string {
  const own = /Insufficient Own Chips\.[^\n]*/.exec(databaseMessage);
  return own ? own[0].trim() : 'Insufficient wallet balance';
}
