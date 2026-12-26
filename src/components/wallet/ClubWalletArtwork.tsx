import { WalletIcon } from '../icons/LobbyIcons';

export type ClubWalletArtworkKind =
  | 'diamonds'
  | 'club_bank'
  | 'promo_wallet'
  | 'union_promo'
  | 'agent_wallet'
  | 'player_wallet'
  | 'union_bank'
  | 'rake_treasury'
  | 'union_rake'
  | 'backup_bbj'
  | 'union_backup_bbj'
  | 'spins_wallet'
  | 'union_spins';

const assets = `${import.meta.env.BASE_URL}assets`;
const emblem = (name: string) =>
  `${assets}/club-buttons/wallets/emblems/wallet-emblem-${name}-v1.webp`;
const reserve = `${assets}/promotions/promo-icon-bad-beat-jackpot-v1.webp`;
const treasury = `${assets}/promotions/promo-icon-rakeback-v1.webp`;
const spins = `${import.meta.env.BASE_URL}game-card-icons/spin.png`;

// Only the emblem is decorative. Labels and balances come from the live row.
export const CLUB_WALLET_ARTWORK: Record<ClubWalletArtworkKind, string> = {
  diamonds: emblem('diamonds'),
  club_bank: 'bank',
  promo_wallet: emblem('promo'),
  union_promo: emblem('promo'),
  agent_wallet: emblem('agent'),
  player_wallet: emblem('player'),
  union_bank: 'bank',
  rake_treasury: treasury,
  union_rake: treasury,
  backup_bbj: reserve,
  union_backup_bbj: reserve,
  spins_wallet: spins,
  union_spins: spins,
};

export const CLUB_BBJ_ARTWORK = `${assets}/promotions/promo-banner-bad-beat-jackpot-v1.webp`;

export function ClubWalletShell({ kind }: { kind: ClubWalletArtworkKind }) {
  const artwork = CLUB_WALLET_ARTWORK[kind];
  return (
    <span className="dw__row-picture" aria-hidden="true">
      {artwork === 'bank' ? (
        <WalletIcon name="bank" />
      ) : (
        <img className="dw__row-shell" src={artwork} alt="" />
      )}
    </span>
  );
}

export function ClubBBJShell({ className = 'dw__bbj-shell' }: { className?: string }) {
  return <img className={className} src={CLUB_BBJ_ARTWORK} alt="" aria-hidden="true" />;
}
