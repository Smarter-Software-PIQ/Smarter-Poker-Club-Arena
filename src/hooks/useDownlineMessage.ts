import { useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import { useClubMessageStore } from '../stores/useClubMessageStore';
import { useVisibilityRefresh } from './useVisibilityRefresh';
import { reportError } from '../utils/errorReporter';

export interface DownlineMessage {
  viewer: string;
  can_edit: boolean;
  message: string | null;
}

export function useDownlineMessage(clubId?: string, viewer?: string) {
  const [answer, setAnswer] = useState<(DownlineMessage & { clubId: string }) | null>(null);
  const version = useClubMessageStore((state) => state.downlineVersion);
  const [refresh, setRefresh] = useState(0);
  useVisibilityRefresh(() => setRefresh((n) => n + 1));
  useEffect(() => {
    setAnswer(null);
    if (!clubId || !viewer) return;
    let current = true;
    const read = async () => {
      const { data, error } = await supabase.rpc('fn_get_downline_lobby_message', {
        p_club_id: clubId,
      });
      if (error) throw error;
      const result = data as DownlineMessage & { ok: boolean };
      if (current && result?.ok && result.viewer === viewer) setAnswer({ ...result, clubId });
    };
    void read().catch((error) => reportError(error, 'useDownlineMessage'));
    return () => {
      current = false;
    };
  }, [clubId, viewer, version, refresh]);
  return answer && answer.clubId === clubId && answer.viewer === viewer ? answer : null;
}
