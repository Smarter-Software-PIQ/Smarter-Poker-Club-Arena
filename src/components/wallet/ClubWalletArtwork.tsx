import './DynamicWallet.css';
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
const reserve = {
  desktop: `${assets}/club-buttons/wallets/desktop/wallet-backup-bbj-wallet-v1.webp`,
  mobile: `${assets}/club-buttons/wallets/mobile/wallet-backup-bbj-wallet-v1.webp`,
};
const treasury = `${assets}/promotions/promo-icon-rakeback-v1.webp`;
const spins = `${import.meta.env.BASE_URL}game-card-icons/spin.png`;

// BBJ keeps its original responsive artwork. All balances remain live text.
export const CLUB_WALLET_ARTWORK: Record<ClubWalletArtworkKind, string | typeof reserve> = {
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

export const CLUB_BBJ_ARTWORK = `${assets}/club-buttons/bbj/bbj-dynamic-plaque-v1.webp`;

export function ClubWalletShell({ kind }: { kind: ClubWalletArtworkKind }) {
  const artwork = CLUB_WALLET_ARTWORK[kind];
  if (typeof artwork !== 'string') {
    return (
      <picture className="dw__row-picture dw__bbj-reserve" aria-hidden="true">
        <source media="(max-width: 640px)" srcSet={artwork.mobile} />
        <img className="dw__row-shell" src={artwork.desktop} alt="" />
      </picture>
    );
  }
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
