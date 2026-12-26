import { useEffect, useState } from 'react';
import { IS_NATIVE_BUILD } from '../../lib/appBase';
import { readLocalSession } from '../../lib/authUtils';
import {
  easyTaskNow,
  microTaskPath,
  readPlayerTasks,
  type EarnOffer,
} from '../../lib/earnDiamondsFeed';
import './EasyTaskOffer.css';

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
  const [task, setTask] = useState<EarnOffer | null>(null);
  useEffect(() => {
    setTask(null);
    if (!player || IS_NATIVE_BUILD) return;
    let current = true;
    readPlayerTasks(player).then(
      (feed) => current && setTask(easyTaskNow(feed)),
      () => undefined
    );
    return () => {
      current = false;
    };
  }, [player]);
  if (!player || IS_NATIVE_BUILD || playingATable()) return null;
  return (
    <div className="easy-task">
      {task && (
        <button type="button" onClick={() => onOpen(microTaskPath(task.id, clubId))}>
          <b>
            Earn {task.payoutDiamonds.toLocaleString('en-US')}{' '}
            {task.payoutDiamonds === 1 ? 'Diamond' : 'Diamonds'}{' '}
            {task.estimatedMinutes === null
              ? task.effort === 'medium' || task.effort === 'long'
                ? 'With This Task'
                : 'With An Easy Task'
              : `In About ${task.estimatedMinutes} ${task.estimatedMinutes === 1 ? 'Minute' : 'Minutes'}`}
          </b>
          <span>{task.title}</span>
        </button>
      )}
    </div>
  );
}
