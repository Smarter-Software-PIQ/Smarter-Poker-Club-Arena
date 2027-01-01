import { useEffect, useState } from 'react';
import { canUseStandaloneClubCreationRoute } from '../lib/gameCreationAccess';
import { fetchGameCreationAccess } from '../services/GameAccessService';
import { resolveClubUUID } from '../utils/clubIdResolver';
import { reportError } from '../utils/errorReporter';

/**
 * Whether this person may open games on this club's own create page: the answer
 * GameCreationGuard gives at that page's door. A link to the page asks here
 * first, so a player or an agent is never offered a page that refuses them.
 * False until the database has said yes.
 */
export function useCanCreateClubGames(
  clubId: string | null | undefined,
  userId: string | null | undefined
): boolean {
  const key = clubId && userId ? `${userId}:${clubId}` : null;
  const [allowedFor, setAllowedFor] = useState<string | null>(null);

  useEffect(() => {
    if (!key || !clubId) return;
    const controller = new AbortController();
    void (async () => {
      try {
        const resolved = await resolveClubUUID(clubId, controller.signal);
        const access = await fetchGameCreationAccess(resolved, controller.signal);
        if (!controller.signal.aborted)
          setAllowedFor(canUseStandaloneClubCreationRoute(access) ? key : null);
      } catch (error) {
        if (controller.signal.aborted) return;
        setAllowedFor(null);
        reportError(error, 'useCanCreateClubGames');
      }
    })();
    return () => controller.abort();
  }, [key, clubId]);

  return key !== null && allowedFor === key;
}
