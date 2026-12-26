import { useCallback, useEffect, useRef, useState } from 'react';
import { useVisibilityRefresh } from '../../hooks/useVisibilityRefresh';
import {
  NO_TASKS,
  readPlayerTasks,
  visibleStarters,
  type EarnFeedState,
} from '../../lib/earnDiamondsFeed';
import MicroTaskCard from './MicroTaskCard';
import MicroTasksDoor from './MicroTasksDoor';
import MicroTasksSection from './MicroTasksSection';
import type { PromoView } from './ClubPromotions';
import './ClubPromotions.css';
import './MicroTasksGuide.css';

const FAILED: EarnFeedState = { ...NO_TASKS, status: 'error' };

/** MICRO TASKS WITHOUT A CLUB. They are paid to the account in Diamonds, so a
 *  player who has not joined one can do them. Nothing here names or asks a club.
 *  The first task leads here only: a club page opens in Dan's own order. */
export default function AccountMicroTasks({
  userId,
  view,
  onView,
  onCount,
  openTask: asked = null,
  onOpenedTask,
}: {
  userId: string;
  view: PromoView;
  onView: (view: PromoView) => void;
  /** Told only what was read: an unread feed is not zero tasks. */
  onCount: (count: number) => void;
  /** One task the address asked for, by its offer id. */
  openTask?: string | null;
  onOpenedTask?: () => void;
}) {
  const [feed, setFeed] = useState<EarnFeedState>(NO_TASKS);
  const [openTask, setOpenTask] = useState<string | null>(null);
  const latest = useRef(0);
  const reload = useCallback(async () => {
    const request = ++latest.current;
    const next = await readPlayerTasks(userId).catch(() => FAILED);
    if (request !== latest.current) return;
    // A failed refresh keeps the tasks already on screen.
    setFeed((held) =>
      next.status === 'error' && (held.status === 'ready' || held.status === 'empty') ? held : next
    );
  }, [userId]);
  useVisibilityRefresh(reload);
  useEffect(() => {
    void reload();
    return () => {
      latest.current += 1;
    };
  }, [reload]);
  const count = feed.offers.length;
  const read = feed.status === 'ready' || feed.status === 'empty';
  useEffect(() => {
    if (read) onCount(count);
  }, [read, count, onCount]);

  if (view === 'micro') {
    return (
      <MicroTasksSection
        userId={userId}
        feed={feed}
        count={count}
        onRetry={() => void reload()}
        onRefresh={reload}
        openOfferId={openTask ?? asked}
        onOpenedOffer={() => {
          setOpenTask(null);
          onOpenedTask?.();
        }}
      />
    );
  }
  const starter = visibleStarters(feed)[0];
  if (view === 'upcoming' || count === 0) return null;
  return (
    <section
      className="arena-case arena-ops-case club-offers-list promo-best"
      aria-label={starter ? 'Best For You Now' : 'Earn Diamonds'}
    >
      <h2 className="arena-section-title">{starter ? 'Best For You Now' : 'Earn Diamonds'}</h2>
      {starter && (
        <MicroTaskCard
          offer={starter}
          onStart={(task) => {
            setOpenTask(task.id);
            onView('micro');
          }}
        />
      )}
      <MicroTasksDoor count={count} onOpen={() => onView('micro')} />
    </section>
  );
}
