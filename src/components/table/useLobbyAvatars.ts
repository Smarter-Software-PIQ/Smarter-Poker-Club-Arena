import { useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { TABLE_AVATAR_COLUMN, tableAvatarFromProfileRow } from '../../lib/tableAvatar';
import { reportError } from '../../utils/errorReporter';

/**
 * The faces beside the names in the game lobby (Dan 2026-12-24). The same
 * column the felt shows (src/lib/tableAvatar.ts), read once per player per
 * opening: the lobby polls every five seconds and a poll with nobody new reads
 * nothing. A failed read is asked again when the lobby next replies (`retryKey`).
 * A player not in the map has not been read yet and wears the default portrait.
 */
export function useLobbyAvatars(
  userIds: readonly string[],
  enabled: boolean,
  retryKey: unknown
): ReadonlyMap<string, string> {
  const [avatars, setAvatars] = useState<ReadonlyMap<string, string>>(() => new Map());
  const asked = useRef(new Set<string>());
  const key = useMemo(() => [...new Set(userIds)].sort().join(','), [userIds]);

  useEffect(() => {
    if (!enabled) asked.current.clear();
  }, [enabled]);

  useEffect(() => {
    if (!enabled || !key || typeof supabase.from !== 'function') return;
    const wanted = key.split(',').filter((id) => !asked.current.has(id));
    if (wanted.length === 0) return;
    for (const id of wanted) asked.current.add(id);
    void (async () => {
      try {
        const { data, error } = await supabase
          .from('profiles')
          .select(`id, ${TABLE_AVATAR_COLUMN}`)
          .in('id', wanted);
        if (error) throw error;
        setAvatars((previous) => {
          const next = new Map(previous);
          const rows = Array.isArray(data) ? (data as unknown as Record<string, unknown>[]) : [];
          for (const row of rows) {
            const avatar = tableAvatarFromProfileRow(row);
            if (typeof row.id === 'string' && avatar) next.set(row.id, avatar);
          }
          return next;
        });
      } catch (error) {
        for (const id of wanted) asked.current.delete(id);
        reportError(error, 'useLobbyAvatars');
      }
    })();
  }, [enabled, key, retryKey]);

  return avatars;
}
