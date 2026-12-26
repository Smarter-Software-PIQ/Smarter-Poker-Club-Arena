import { supabase } from '../lib/supabase';

const PAGE = 200;

/**
 * Members of one club not seen for `days` days, from the roster the dashboard
 * already shows. `ca_club_members` works out "last active" from real log-ins and
 * presence. The columns on club_members itself (last_active, last_active_at)
 * have no writer: they said every member of every club was inactive.
 */
export async function countInactiveMembers(
  clubId: string,
  days: number,
  now = Date.now()
): Promise<{ inactive: number; total: number }> {
  const since = now - days * 86_400_000;
  let active = 0;
  for (let offset = 0; ; offset += PAGE) {
    const { data, error } = await supabase.rpc('ca_club_members', {
      p_club_id: clubId,
      p_sort: 'last_active',
      p_limit: PAGE,
      p_offset: offset,
    });
    if (error) throw error;
    const rows: { last_active: string | null; is_online?: boolean; total_count: number }[] =
      data ?? [];
    const seen = rows.filter(
      (row) => row.is_online || (row.last_active && new Date(row.last_active).getTime() >= since)
    ).length;
    active += seen;
    const total = Number(rows[0]?.total_count ?? 0);
    // Every page is read: a member seated now can sort last, behind absent ones,
    // because the order goes by the last visit and not by who is at a table.
    if (rows.length < PAGE || offset + PAGE >= total) {
      return {
        inactive: Math.max(0, Math.max(total, offset + rows.length) - active),
        total: Math.max(total, offset + rows.length),
      };
    }
  }
}
