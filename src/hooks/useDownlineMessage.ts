import { useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import {
  type DownlineMessage,
  resolvedDownline,
  useClubMessageStore,
} from '../stores/useClubMessageStore';
import { useVisibilityRefresh } from './useVisibilityRefresh';
import { reportError } from '../utils/errorReporter';

export type DownlineFailure = { retry: () => void };
type Answer = { clubId: string; viewer: string; value: DownlineMessage | DownlineFailure };

export function useDownlineMessage(clubId?: string, viewer?: string) {
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [refresh, setRefresh] = useState(0);
  const retry = () => setRefresh((n) => n + 1);
  useVisibilityRefresh(retry);
  useEffect(() => {
    setAnswer(null);
    if (!clubId || !viewer) return;
    let current = true;
    // An edit returns the resolved message, including inheritance after a clear.
    // A slower read started before the edit must never overwrite that response.
    const unsubscribe = useClubMessageStore.subscribe(({ downlineSave: saved }, prev) => {
      if (saved !== prev.downlineSave && saved?.clubId === clubId && saved.viewer === viewer) {
        current = false;
        setAnswer({ clubId, viewer, value: saved });
      }
    });
    const read = async () => {
      const { data, error } = await supabase.rpc('fn_get_downline_lobby_message', {
        p_club_id: clubId,
      });
      if (!current) return;
      if (error) throw error;
      setAnswer({ clubId, viewer, value: resolvedDownline(data, viewer) });
    };
    void read().catch((error) => {
      if (!current) return;
      setAnswer({ clubId, viewer, value: { retry } });
      reportError(error, 'useDownlineMessage');
    });
    return () => {
      current = false;
      unsubscribe();
    };
  }, [clubId, viewer, refresh]);
  if (!clubId || !viewer) return undefined;
  return answer?.clubId === clubId && answer.viewer === viewer ? answer.value : null;
}
