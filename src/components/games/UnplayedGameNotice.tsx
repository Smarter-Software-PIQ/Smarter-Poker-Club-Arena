import { useCallback, useEffect, useState } from 'react';
import {
  UnplayedGameService,
  unplayedGameTitle,
  unplayedNoticeCopy,
  unplayedPaid,
  type UnplayedSettlement,
} from '../../services/UnplayedGameService';
import { useAutoSettle } from '../../hooks/useAutoSettle';
import { reportError } from '../../utils/errorReporter';
import { WheelPrizeArt } from '../wheel/WheelPrizeArt';
import styles from './UnplayedGameNotice.module.css';

/**
 * THE PLAYER IS TOLD WHAT THE 24-HOUR RULE PAID (owner ruling 2026-12-22). A
 * won game left unplayed for a day is settled by the server at 1.5x its spin,
 * in chips, and a game left part-way is finished for the player. This prints one row for each settlement the player has not seen,
 * in the game's own approved art, with what was credited.
 *
 * It reads by itself and mends by itself: a failed read goes again on the
 * page's usual schedule and prints nothing meanwhile, so a notice is never
 * guessed. With no settlement it renders nothing at all.
 *
 * #SmarterDesign: a thin chrome case holding chrome rows, the workspace's own
 * painted slices and inks. No painted console frame.
 */
export default function UnplayedGameNotice({
  clubId,
  floating = false,
}: {
  clubId: string | null;
  /** Laid over the page it is on (the wheel's one-screen cabinet) instead of
   * taking a row of it. On a scrolling page (the lobby) it sits in the flow. */
  floating?: boolean;
}) {
  const [notices, setNotices] = useState<UnplayedSettlement[]>([]);
  const [failures, setFailures] = useState(0);
  const read = useCallback(async () => {
    if (!clubId) return;
    try {
      const next = await UnplayedGameService.unseen(clubId);
      setNotices(next);
      setFailures(0);
    } catch (error) {
      reportError(error, 'UnplayedGameNotice.read');
      setFailures((count) => count + 1);
    }
  }, [clubId]);
  useEffect(() => {
    setNotices([]);
    void read();
  }, [read]);
  useAutoSettle(failures > 0, failures, async () => {
    await read();
    return true;
  });
  if (!clubId || notices.length === 0) return null;
  const seen = () => {
    const ids = notices.map((notice) => notice.id);
    // Taken down at once; the acknowledgement is idempotent, and a notice the
    // server did not hear about simply shows again on the next visit.
    setNotices([]);
    void UnplayedGameService.acknowledge(clubId, ids).catch((error) =>
      reportError(error, 'UnplayedGameNotice.acknowledge')
    );
  };
  return (
    <section
      className={floating ? `${styles.notice} ${styles.floating}` : styles.notice}
      aria-label="Unplayed Games Paid"
      data-unplayed-notice
    >
      <h2 className={styles.title}>
        Unplayed Games Paid<small>After 24 Hours</small>
      </h2>
      <ul className={styles.rows}>
        {notices.map((notice) => {
          const paid = unplayedPaid(notice);
          return (
            <li key={notice.id} className={styles.row}>
              <WheelPrizeArt
                segment={
                  notice.game === 'cards'
                    ? { kind: 'diamonds' }
                    : { kind: 'bonus', game: notice.game }
                }
                className={styles.art}
              />
              <span className={styles.copy}>
                <strong>{unplayedGameTitle(notice.game)}</strong>
                <span>
                  {notice.outcome === 'paid'
                    ? 'Unplayed, Paid 1.5x Of Your Spin'
                    : 'Unfinished, Finished For You'}
                </span>
              </span>
              <span className={styles.paid}>
                <strong>{paid.amount}</strong>
                <span>{paid.unit}</span>
              </span>
              <span className="sr-only">{unplayedNoticeCopy(notice)}</span>
            </li>
          );
        })}
      </ul>
      <button type="button" className={styles.key} onClick={seen}>
        Got It
      </button>
    </section>
  );
}
