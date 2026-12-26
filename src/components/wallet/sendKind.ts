/**
 * WHAT A SEND IS, IN ONE LINE, UNDER THE AMOUNT (2026-12-24).
 *
 * Chips sent from a real wallet make the player a depositor, and free chips do
 * not. Staff sent free chips out of the Club Bank because nothing on the sheet
 * said which was which. The rule mirrors the database (fn_ca_net_deposits): a
 * sale lands in a PLAYER wallet from the Club Bank or somebody else's Agent
 * Wallet; your own Agent Wallet chips moved to yourself are not a sale.
 *
 * Null means the line would not be true of this send, so nothing is printed.
 */
export const SEND_COUNTS_AS_DEPOSIT =
  'Counts As A Deposit. Sending Free Chips? Use The Promo Wallet.';
export const SEND_IS_FREE_CHIPS =
  'Free Chips. The Player Can Play Them Now And Cash Them Out After 4x In Fees.';
export const SEND_IS_OWN_TRANSFER = 'Your Own Transfer. Not A Deposit.';

export function sendKindLine(send: {
  source: string;
  destination: string;
  toSelf: boolean;
}): string | null {
  // A promo wallet is an agent's float for giving chips away, not a player's chips.
  if (send.destination === 'promo_wallet') return null;
  if (send.source === 'promo_wallet' || send.source === 'club_promo_wallet')
    return SEND_IS_FREE_CHIPS;
  if (send.destination !== 'player_wallet') return null;
  if (send.source === 'agent_wallet')
    return send.toSelf ? SEND_IS_OWN_TRANSFER : SEND_COUNTS_AS_DEPOSIT;
  return send.source === 'club_bank' ? SEND_COUNTS_AS_DEPOSIT : null;
}
