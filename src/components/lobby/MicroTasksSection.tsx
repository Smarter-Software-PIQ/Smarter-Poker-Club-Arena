import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { EarnFeedState } from '../../lib/earnDiamondsFeed';
import MicroTasksMenu, { type MicroTasksMenuProps } from './MicroTasksMenu';
import MicroTasksConsent from './MicroTasksConsent';
import MicroTasksPlayerPanel from './MicroTasksPlayerPanel';
import { HowItWorks } from './MicroTasksGuide';
import './ClubPromotions.css';
import './MicroTasksGuide.css';

function StreakFlameSvg() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12 2c.7 3.2-1.8 5.4-3.2 7.3C7.5 11.1 7 12.7 7 14.5A5 5 0 0 0 12 19.5a5 5 0 0 0 5-5c0-3.3-2.1-6.1-3.3-8.1-.3 1.4-1.1 2.2-1.9 2.6.8-2.2.9-4.7.2-7z" />
    </svg>
  );
}

const SURVEYS_WAIT_MS = 4000;

/** The Micro Tasks view: what the feed said, in words, then the tasks. The tasks
 *  belong to the account, so a player with no club has the same view. */
export default function MicroTasksSection({
  feed,
  count,
  onRetry,
  children,
  ...menu
}: Omit<MicroTasksMenuProps, 'feed'> & {
  feed: EarnFeedState;
  /** Every task listed here, the club's own included. */
  count: number;
  onRetry: () => void;
  /** The club's own tasks, under the partners'. */
  children?: ReactNode;
}) {
  /* The player's own surveys can take longer than the list. When the server says so
     the list is read once more, and never again for this visit. */
  const { onRefresh } = menu;
  const refresh = useRef(onRefresh);
  refresh.current = onRefresh;
  const [panelOffer, setPanelOffer] = useState<string | null>(null);
  const readAgain = useRef(false);
  const [lastRead, setLastRead] = useState(false);
  const pending = feed.surveysPending === true;
  useEffect(() => {
    if (!pending || readAgain.current) return;
    const timer = setTimeout(() => {
      readAgain.current = true;
      void Promise.resolve(refresh.current()).finally(() => setLastRead(true));
    }, SURVEYS_WAIT_MS);
    return () => clearTimeout(timer);
  }, [pending]);
  const [howOpen, setHowOpen] = useState(false);
  const listed =
    feed.offers.length > 0 ||
    feed.inProgressOffers.length > 0 ||
    feed.completedOffers.length > 0 ||
    (feed.holds?.length ?? 0) > 0;
  const read = feed.status === 'ready' || feed.status === 'empty';
  const unread =
    feed.status === 'error'
      ? feed.error || 'Micro Tasks Could Not Be Loaded'
      : feed.tasksUnread
        ? 'Micro Tasks Could Not Be Loaded'
        : feed.historyUnread
          ? 'Your Started And Finished Tasks Could Not Be Read'
          : null;
  return (
    <section
      className="arena-case arena-ops-case club-offers-list"
      aria-label="Micro Tasks"
      aria-busy={feed.status === 'loading' || undefined}
    >
      <div className="micro-head">
        <h2 className="arena-section-title">
          Micro Tasks
          {/* Tasks that could not be read are not zero tasks. */}
          {((read && !feed.tasksUnread) || (count > 0 && feed.status !== 'loading')) && (
            <small>{count}</small>
          )}
          {feed.streak && feed.streak.currentDays > 0 && (
            <span className="micro-tasks-streak-pill">
              <StreakFlameSvg />
              <b>
                Daily Streak: {feed.streak.currentDays}{' '}
                {feed.streak.currentDays === 1 ? 'Day' : 'Days'}
              </b>
              {feed.streak.bestDays > 0 && (
                <small>
                  Best {feed.streak.bestDays} {feed.streak.bestDays === 1 ? 'Day' : 'Days'}
                </small>
              )}
              {feed.streak.activeToday && (
                <span className="micro-tasks-streak-pill__today">Active</span>
              )}
              {(feed.streak.nextDailyDiamonds ?? 0) > 0 && (
                <small>
                  +{(feed.streak.nextDailyDiamonds ?? 0).toLocaleString('en-US')} Diamonds Each
                  Further Day
                </small>
              )}
              {(feed.streak.nextBonusDiamonds ?? 0) > 0 &&
                (feed.streak.nextMilestoneDays ?? 0) > 0 && (
                  <small>
                    +{(feed.streak.nextBonusDiamonds ?? 0).toLocaleString('en-US')} Diamonds At{' '}
                    {feed.streak.nextMilestoneDays} Days
                  </small>
                )}
            </span>
          )}
        </h2>
        <button
          type="button"
          style={{ minWidth: 44 }}
          aria-label="How It Works And Survey Settings"
          aria-expanded={howOpen}
          onClick={() => setHowOpen(!howOpen)}
        >
          ?
        </button>
      </div>
      {howOpen && <HowItWorks />}
      {howOpen && feed.status !== 'signed_out' && feed.status !== 'loading' && (
        <MicroTasksConsent />
      )}
      {feed.status === 'loading' && <div role="status">Reading Micro Tasks</div>}
      {feed.status === 'signed_out' && <div role="status">Sign In To See Micro Tasks</div>}
      {unread && (
        <div className="club-offers-retry">
          {unread}
          <button type="button" onClick={onRetry}>
            Try Again
          </button>
        </div>
      )}
      {read && count === 0 && !listed && <div role="status">No Micro Tasks Available Yet</div>}
      {feed.status !== 'signed_out' && menu.userId && (
        <MicroTasksPlayerPanel userId={menu.userId} onOpenOffer={setPanelOffer} />
      )}
      {read && listed && (
        <MicroTasksMenu
          feed={feed}
          surveysComing={pending && !lastRead}
          {...menu}
          openOfferId={panelOffer ?? menu.openOfferId}
          onOpenedOffer={() => {
            setPanelOffer(null);
            menu.onOpenedOffer?.();
          }}
        />
      )}
      {children}
    </section>
  );
}
