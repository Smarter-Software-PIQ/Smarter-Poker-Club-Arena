import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import haptic from '../../services/HapticService';
import { IS_NATIVE_BUILD } from '../../lib/appBase';
import { readClubPromoReady, readyRewardCount } from '../../lib/clubPromoReady';
import { useVisibilityRefresh } from '../../hooks/useVisibilityRefresh';
import './TriviaLiveBanner.css';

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
      <svg
        width="24"
        height="24"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <rect x="3" y="7" width="18" height="5" rx="1" />
        <path d="M5 12V21H19V12M12 7V21M12 7C1 7 9 -3 12 7C15 -3 23 7 12 7Z" />
      </svg>
      <span className="lobby-club-promotions-pill__copy">
        <span className="lobby-club-promotions-pill__label">Club Promotions</span>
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
