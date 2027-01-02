import { useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import { reportError } from '../utils/errorReporter';

/** Opens of this club's invite links, the people who joined, and those of them who have played. */
export interface ClubFirstPlayers {
  opened: number;
  joined: number;
  played: number;
}

function parse(data: unknown, clubId: string): ClubFirstPlayers | null {
  if (!data || typeof data !== 'object') return null;
  const { clubId: answered, opened, joined, played } = data as Record<string, unknown>;
  if (answered !== clubId) return null;
  const figures = [opened, joined, played];
  if (!figures.every((n) => typeof n === 'number' && Number.isInteger(n) && n >= 0)) return null;
  return { opened, joined, played } as ClubFirstPlayers;
}

/**
 * How a new club's first invites are going (fn_club_first_players). `clubId` is null when nobody is being shown the
 * first steps, and nothing is asked. A read that fails, or a database without it, shows nothing.
 */
export function useClubFirstPlayers(
  clubId: string | null,
  revision: string
): ClubFirstPlayers | null {
  const [answer, setAnswer] = useState<{ clubId: string; players: ClubFirstPlayers | null }>();
  useEffect(() => {
    if (!clubId) return;
    let live = true;
    void (async () => {
      let players: ClubFirstPlayers | null = null;
      try {
        const { data, error } = await supabase.rpc(
          'fn_club_first_players' as never,
          { p_club_id: clubId } as never
        );
        if (error) throw error;
        players = parse(data, clubId);
      } catch (error) {
        reportError(error, 'useClubFirstPlayers.read');
      }
      if (live) setAnswer({ clubId, players });
    })();
    return () => {
      live = false;
    };
  }, [clubId, revision]);
  return answer && answer.clubId === clubId ? answer.players : null;
}
