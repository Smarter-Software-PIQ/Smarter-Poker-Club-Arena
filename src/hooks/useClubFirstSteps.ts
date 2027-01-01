import { useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import { reportError } from '../utils/errorReporter';

export interface ClubFirstStepsState {
  invited: boolean;
  chipsSent: boolean;
  gamePlayed: boolean;
}

/** The server's answer for this club, or null for anything that is not one. */
function parseFirstSteps(data: unknown, clubId: string): ClubFirstStepsState | null {
  if (!data || typeof data !== 'object') return null;
  const { clubId: answered, invited, chipsSent, gamePlayed } = data as Record<string, unknown>;
  if (answered !== clubId) return null;
  if (
    typeof invited !== 'boolean' ||
    typeof chipsSent !== 'boolean' ||
    typeof gamePlayed !== 'boolean'
  )
    return null;
  return { invited, chipsSent, gamePlayed };
}

/**
 * The first steps of a new club, read from fn_club_first_steps. `clubId` is null
 * when this viewer or club has none, and nothing is asked. `revision` is anything
 * whose change may have finished a step. A read that fails shows nothing.
 */
export function useClubFirstSteps(
  clubId: string | null,
  revision: string
): ClubFirstStepsState | null {
  const [answer, setAnswer] = useState<{ clubId: string; steps: ClubFirstStepsState | null }>();

  useEffect(() => {
    if (!clubId) return;
    let live = true;
    void (async () => {
      let steps: ClubFirstStepsState | null = null;
      try {
        const { data, error } = await supabase.rpc(
          'fn_club_first_steps' as never,
          {
            p_club_id: clubId,
          } as never
        );
        if (error) throw error;
        steps = parseFirstSteps(data, clubId);
      } catch (error) {
        reportError(error, 'useClubFirstSteps.read');
      }
      if (live) setAnswer({ clubId, steps });
    })();
    return () => {
      live = false;
    };
  }, [clubId, revision]);

  return answer && answer.clubId === clubId ? answer.steps : null;
}
