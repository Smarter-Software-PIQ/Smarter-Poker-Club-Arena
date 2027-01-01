import './LobbyIcon.css';
import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { useWalletStore } from '../../stores/useWalletStore';
import { withClubContext } from '../../utils/clubScopedPath';
import { formatWalletChips } from '../../utils/format';

export function LobbyPlayerWalletRow({
  userId,
  clubId,
  clubBalance,
}: {
  userId?: string;
  clubId?: string;
  /** When provided, shows the exact club-scoped balance (`club_members.chip_balance`) rather than cross-club summed chips. */
  clubBalance?: number | null;
}) {
  const usesClubBalance = clubBalance !== undefined;
  const storeAvailable = useWalletStore((state) =>
    !usesClubBalance && userId && state._balancesUserId === userId && state._balancesAt > 0
      ? state.balances.PLAYER.available
      : null
  );
  const loadBalances = useWalletStore((state) => state.loadBalances);
  useEffect(() => {
    if (!usesClubBalance && userId) void loadBalances(userId);
  }, [usesClubBalance, userId, loadBalances]);

  const displayed = usesClubBalance ? clubBalance : storeAvailable;

  return (
    <Link className="lobby-player-wallet" to={withClubContext('/wallet', clubId)}>
      <span aria-hidden="true" className="lobby-icon lobby-icon--wallet" />
      <span>Player Wallet Balance</span>
      <strong>{formatWalletChips(displayed)}</strong>
      <span aria-hidden="true" className="lobby-player-wallet__chevron">
        ›
      </span>
    </Link>
  );
}
