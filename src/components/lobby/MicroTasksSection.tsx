import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { EarnFeedState } from '../../lib/earnDiamondsFeed';
import MicroTasksMenu, { type MicroTasksMenuProps } from './MicroTasksMenu';
import { HowItWorks } from './MicroTasksGuide';
import './ClubPromotions.css';
import './MicroTasksGuide.css';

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
    feed.offers.length > 0 || feed.inProgressOffers.length > 0 || feed.completedOffers.length > 0;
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
        </h2>
        <button type="button" aria-expanded={howOpen} onClick={() => setHowOpen(!howOpen)}>
          How It Works
        </button>
      </div>
      {howOpen && <HowItWorks />}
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
      {read && listed && (
        <MicroTasksMenu feed={feed} surveysComing={pending && !lastRead} {...menu} />
      )}
      {children}
    </section>
  );
}
