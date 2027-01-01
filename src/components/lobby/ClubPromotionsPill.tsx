import { UnreadDepositBadge } from './DepositBadge';
import './LobbyIcon.css';
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import haptic from '../../services/HapticService';
import { IS_NATIVE_BUILD } from '../../lib/appBase';
import { readClubPromoReady, readyRewardCount } from '../../lib/clubPromoReady';
import { useVisibilityRefresh } from '../../hooks/useVisibilityRefresh';
import './ClubPromotionsPill.css';

/** The lobby's door to Club Promotions. It says how many rewards are waiting,
 *  and keeps its ordinary words when the count is zero or could not be read. */
export default function ClubPromotionsPill({
  clubId,
  userId,
}: {
  clubId: string;
  userId?: string;
}) {
  const [answer, setAnswer] = useState<{ scope: string; count: number } | null>(null);
  const scope = `${userId ?? ''}:${clubId}`;
  const read = useCallback(async () => {
    if (!userId) return;
    try {
      const ready = await readClubPromoReady(clubId, userId);
      setAnswer({ scope, count: readyRewardCount(ready, IS_NATIVE_BUILD) });
    } catch {
      /* The door still opens; the page states what could not be read. */
    }
  }, [clubId, userId, scope]);
  useVisibilityRefresh(read);
  useEffect(() => {
    // After the lobby's own reads: the count is never what the lobby waits for.
    const timer = setTimeout(() => void read(), 1500);
    return () => clearTimeout(timer);
  }, [read]);
  const count = answer?.scope === scope ? answer.count : 0;
  return (
    <Link
      to={`/clubs/${clubId}/promotions`}
      className="lobby-club-promotions-pill"
      data-testid="club-lobby-promotions-pill"
      data-ready={count > 0 || undefined}
      onClick={() => haptic.light()}
    >
      <span aria-hidden="true" className="lobby-icon lobby-icon--gift" />
      <span className="lobby-club-promotions-pill__copy">
        <span className="lobby-club-promotions-pill__label">
          Club Promotions {userId && <UnreadDepositBadge key={scope} clubId={clubId} />}
        </span>
        <span className="lobby-club-promotions-pill__sub">
          {count > 0
            ? `${count} ${count === 1 ? 'Reward' : 'Rewards'} Ready`
            : 'View Offers And Bonuses'}
        </span>
      </span>
      <span className="lobby-club-promotions-pill__cta" aria-hidden="true">
        Open
      </span>
    </Link>
  );
}
