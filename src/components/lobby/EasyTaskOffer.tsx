import { useEffect, useState } from 'react';
import { IS_NATIVE_BUILD } from '../../lib/appBase';
import { readLocalSession } from '../../lib/authUtils';
import type { EarnOffer } from '../../lib/earnDiamondsFeed';
import './EasyTaskOffer.css';

function easyTaskTimeWords(task: EarnOffer, shownTime: (offer: EarnOffer) => string): string {
  if (!task.timeSource && task.estimatedMinutes !== null) {
    return `In About ${task.estimatedMinutes} ${task.estimatedMinutes === 1 ? 'Minute' : 'Minutes'}`;
  }
  return shownTime(task);
}

/** The task page would take a player off a table still being played. */
const playingATable = () => Number(document.body?.getAttribute('data-ca-live-tables') ?? '0') > 0;

/**
 * ONE EASY TASK AT THE MOMENT A PLAYER NEEDS DIAMONDS: out of chips, knocked out,
 * or short of an entry. It is a line inside a surface that is already open, never a
 * popup. The tasks are read once that surface is on screen, and its place is kept
 * from the start, so nothing under it moves. With no easy task, no answer, another
 * table still running or an app store build, it says nothing.
 */
export default function EasyTaskOffer({
  userId,
  clubId,
  onOpen,
}: {
  /** Whoever this surface belongs to. Without it, the player signed in here. */
  userId?: string;
  clubId?: string | null;
  /** Leaves for the task, however this surface closes itself. */
  onOpen: (path: string) => void;
}) {
  const player = userId ?? readLocalSession()?.userId;
  const [offer, setOffer] = useState<{ task: EarnOffer; path: string; timeWords: string } | null>(
    null
  );
  useEffect(() => {
    setOffer(null);
    if (!player || IS_NATIVE_BUILD) return;
    let current = true;
    // Loaded here, not with the page: the games and the table results carry this
    // line, and a player who is not short must not download the task list for it.
    import('../../lib/earnDiamondsFeed')
      .then(async ({ easyTaskNow, microTaskPath, microTaskShownTime, readPlayerTasks }) => {
        if (!current) return; // The surface closed while the code was on its way.
        const task = easyTaskNow(await readPlayerTasks(player));
        if (current && task)
          setOffer({
            task,
            path: microTaskPath(task.id, clubId),
            timeWords: easyTaskTimeWords(task, microTaskShownTime),
          });
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [player, clubId]);
  if (!player || IS_NATIVE_BUILD || playingATable()) return null;
  const task = offer?.task;
  return (
    <div className="easy-task">
      {task && offer && (
        <button type="button" onClick={() => onOpen(offer.path)}>
          <b>
            Earn {task.payoutDiamonds.toLocaleString('en-US')}{' '}
            {task.payoutDiamonds === 1 ? 'Diamond' : 'Diamonds'}{' '}
            {offer.timeWords
              ? offer.timeWords
              : task.effort === 'medium' || task.effort === 'long'
                ? 'With This Task'
                : 'With An Easy Task'}
          </b>
          <span>{task.title}</span>
        </button>
      )}
    </div>
  );
}
