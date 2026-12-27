/** Return wallets owned by the claimant; promo cannot become cash on reclaim. */
export type ClaimDestination =
  | 'club_bank'
  | 'club_promo_wallet'
  | 'agent_wallet'
  | 'player_wallet'
  | 'promo_wallet';
export const CLAIM_DESTINATION_LABELS: Record<ClaimDestination, string> = {
  club_bank: 'Club Bank',
  club_promo_wallet: 'Club Promo Wallet',
  agent_wallet: 'My Agent Wallet',
  player_wallet: 'My Player Wallet',
  promo_wallet: 'My Promo Wallet',
};
export function claimReturnWallets(source: string, role: string): ClaimDestination[] {
  if (source === 'member_promo_wallet') return role === 'owner' ? ['club_promo_wallet'] : [];
  const staff = ['owner', 'co_owner', 'admin'].includes(role);
  if (source === 'promo_wallet')
    return staff ? ['promo_wallet', 'club_promo_wallet'] : ['promo_wallet'];
  return [
    'agent_wallet',
    ...(role === 'admin' ? [] : ['player_wallet' as const]),
    'promo_wallet',
    ...(staff ? ['club_bank' as const, 'club_promo_wallet' as const] : []),
  ];
}

/** The cashier reads both values together. Never infer promo from prior grants. */
export function agentTransferLimit(balance: number | null, transferable: unknown, amount: number) {
  if (balance === null || transferable == null || transferable === '') return null;
  const available = Number(transferable);
  if (!Number.isFinite(available) || available < 0 || available > balance) return null;
  const promo = (Math.round(balance * 100) - Math.round(available * 100)) / 100;
  const over = amount > available && promo > 0;
  const message =
    `${available.toFixed(2)} chips can be moved.` +
    (over ? ` ${promo.toFixed(2)} are promo chips that can't be moved to another wallet.` : '');
  return { available, over, message };
}
