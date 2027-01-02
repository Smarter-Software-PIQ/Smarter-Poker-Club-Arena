import { useCallback, useEffect, useState } from 'react';
import { readClubHorses } from '../lib/clubHorses';
import { reportError } from '../utils/errorReporter';

const key = (clubId: string, userId: string) => `club-horses-told:${clubId}:${userId}`;

function wasTold(clubId: string, userId: string): boolean {
  try {
    return window.localStorage.getItem(key(clubId, userId)) !== null;
  } catch {
    return false;
  }
}

/**
 * Whether this owner still has to be told that the club may have Horses (owner order, 2027-01-02). The database says
 * who may have them (fn_club_horses_state); everybody else, every union club and every failed read is told nothing.
 *
 * It goes, and stays gone, when Horses have ever been turned on in this club (a limit is saved then), or when this
 * owner has opened the setting from here or said Not Now. Telling somebody twice is the only cost of a cleared browser,
 * so that answer is kept on the device.
 */
export function useClubHorsesNews(clubId: string | null, userId: string, revision: string) {
  const [open, setOpen] = useState<string | null>(null);

  useEffect(() => {
    if (!clubId || !userId || wasTold(clubId, userId)) return;
    let live = true;
    readClubHorses(clubId)
      .then((horses) => {
        const news =
          horses !== null &&
          horses.refusal === null &&
          !horses.enabled &&
          horses.maxChips === null &&
          !wasTold(clubId, userId);
        if (live) setOpen(news ? clubId : null);
      })
      .catch((error) => {
        reportError(error, 'useClubHorsesNews.read');
        if (live) setOpen(null);
      });
    return () => {
      live = false;
    };
  }, [clubId, userId, revision]);

  const told = useCallback(() => {
    setOpen(null);
    if (!clubId || !userId) return;
    try {
      window.localStorage.setItem(key(clubId, userId), new Date().toISOString());
    } catch {
      /* A browser that keeps nothing says it again next time. */
    }
  }, [clubId, userId]);

  return { show: clubId !== null && open === clubId, told };
}
