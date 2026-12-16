import { useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import { readMttArtworkProjection } from '../services/readMttArtworkProjection';
import { runWithRequestDeadline } from '../utils/requestDeadline';
import { reportError } from '../utils/errorReporter';
import type { ThumbnailEvent } from '../components/tournament/mttThumbnail';

type Notice = {
  type?: string | null;
  actor_avatar_url?: string | null;
  data?: Record<string, unknown> | null;
};

export function notificationTournamentId(row: Notice) {
  if (row.actor_avatar_url || !row.type?.startsWith('tournament_')) return '';
  const id = row.data?.tournament_id ?? row.data?.tournamentId;
  return typeof id === 'string' && /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(id) ? id : '';
}

// Never trust an image URL supplied in notification metadata. Resolve visible
// public events in one authenticated request, leaving all other tiles intact.
export function useMttNotificationArt(owner: string | null | undefined, notices: Notice[]) {
  const ids = [...new Set(notices.map(notificationTournamentId).filter(Boolean))]
    .slice(0, 50)
    .sort()
    .join(',');
  const scope = owner && ids ? owner + ':' + ids : '';
  const [art, setArt] = useState<{ scope: string; urls: Map<string, string> }>();
  useEffect(() => {
    if (!scope) return;
    const controller = new AbortController();
    void runWithRequestDeadline(
      async (signal) => {
        const { data, error } = await readMttArtworkProjection<ThumbnailEvent[]>(
          (extra) =>
            supabase
              .from('tournaments')
              .select(
                'id, name, club_id, is_private, format_contract, start_time, tournament_type, game_type, variant, buy_in_amount, buy_in_fee, guaranteed_prize' +
                  extra
              )
              .eq('is_private', false)
              .in('id', ids.split(','))
              .abortSignal(signal),
          signal
        );
        if (error) throw error;
        const urls = new Map<string, string>();
        if (data?.length && !signal.aborted) {
          const { publicMttThumbnail } = await import('../components/tournament/mttThumbnail');
          for (const event of data) {
            const src = publicMttThumbnail(event);
            if (src) urls.set(event.id, src);
          }
        }
        return urls;
      },
      { signal: controller.signal }
    ).then(
      (urls) => {
        if (!controller.signal.aborted) setArt({ scope, urls });
      },
      (error) => {
        if (!controller.signal.aborted) reportError(error, 'NotificationsPage.tournamentArt');
      }
    );
    return () => controller.abort();
  }, [scope, ids]);
  return art?.scope === scope ? art.urls : undefined;
}
