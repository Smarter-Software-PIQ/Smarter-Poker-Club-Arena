import { canHoldAgentWallet, holdsPlayerWallet } from '../components/wallet/walletRows';
import { normaliseRole, type ClubRole } from '../types/clubRoles';

export type SendSource =
  | 'agent_wallet'
  | 'club_bank'
  | 'promo_wallet'
  | 'club_promo_wallet'
  | 'player_wallet';
export type SendDestination = 'player_wallet' | 'agent_wallet' | 'promo_wallet';
export const SEND_SOURCE_LABELS: Record<SendSource, string> = {
  player_wallet: 'Your Player Wallet',
  agent_wallet: 'Your Agent Wallet',
  club_bank: 'The Main Bank',
  promo_wallet: 'Your Promo Wallet',
  club_promo_wallet: 'The Club Promo Wallet',
};
export const SEND_DESTINATION_LABELS: Record<SendDestination, string> = {
  player_wallet: 'Player Wallet',
  agent_wallet: 'Agent Wallet',
  promo_wallet: 'Promo Wallet',
};
export const PROMO_TICKET_SENDER_ROLES: readonly ClubRole[] = [
  'owner',
  'co_owner',
  'super_agent',
  'agent',
  'sub_agent',
];
export function canSendPromoTicket(role: unknown): boolean {
  return PROMO_TICKET_SENDER_ROLES.includes(normaliseRole(role));
}
export function recipientSendWallets(role: unknown): SendDestination[] {
  return [
    ...(canHoldAgentWallet(role) ? (['agent_wallet', 'promo_wallet'] as const) : []),
    ...(holdsPlayerWallet(role) ? (['player_wallet'] as const) : []),
  ];
}

/** What the viewer's own wallets hold; null or absent means not read. */
export type SendSourceBalances = Partial<Record<SendSource, number | null>>;
const PROMO_SEND_SOURCES: readonly SendSource[] = ['promo_wallet', 'club_promo_wallet'];
const readChips = (balances: SendSourceBalances, source: SendSource): number | null => {
  const held = balances[source];
  return typeof held === 'number' && Number.isFinite(held) ? held : null;
};

/**
 * The wallet a send form opens on (CLAUDE.md 10.91: a form never chooses a
 * wallet without reading balances). The fallback stays while it holds chips or
 * its balance is unread: an unread wallet is unknown, never empty. When it is
 * known to hold nothing, the allowed chip wallet holding the most is returned
 * (the earlier one in `allowed` wins a tie). A promo wallet is never chosen
 * here, and nothing outside `allowed` is returned while `allowed` offers a
 * chip wallet.
 */
export function preferredSendSource<S extends SendSource>(
  balances: SendSourceBalances,
  fallback: S,
  allowed: readonly S[]
): S {
  const fallbackAllowed = allowed.includes(fallback);
  const fallbackHeld = readChips(balances, fallback);
  if (fallbackAllowed && (fallbackHeld === null || fallbackHeld > 0)) return fallback;
  const chipSources = allowed.filter((source) => !PROMO_SEND_SOURCES.includes(source));
  let best: S | null = null;
  let bestHeld = 0;
  for (const source of chipSources) {
    const held = readChips(balances, source);
    if (held !== null && held > bestHeld) {
      best = source;
      bestHeld = held;
    }
  }
  if (best) return best;
  if (fallbackAllowed) return fallback;
  return chipSources[0] ?? allowed[0] ?? fallback;
}

/**
 * Whether the balances say enough to choose the opening wallet for good: the
 * fallback is read and funded, or it is read as empty and every other allowed
 * chip wallet is read too. Until then the form keeps waiting for the read.
 */
export function sendSourceBalancesRead<S extends SendSource>(
  balances: SendSourceBalances,
  fallback: S,
  allowed: readonly S[]
): boolean {
  const fallbackHeld = readChips(balances, fallback);
  if (fallbackHeld === null) return false;
  if (fallbackHeld > 0 && allowed.includes(fallback)) return true;
  return allowed
    .filter((source) => !PROMO_SEND_SOURCES.includes(source))
    .every((source) => readChips(balances, source) !== null);
}
