// Bind to Club Arena's existing tournament events. The clip exporter supplies
// samples explicitly. Never use them as a fallback for a tournament.
export function readEvent(kind, payload, tournamentId, seats = []) {
  if (!tournamentId || payload?.tournamentId !== tournamentId) return null;
  const heads = kind === 'HEADS_UP_SWITCH';
  if (!heads && kind !== 'FINAL_TABLE_REACHED') return null;
  const rows = heads ? [payload.player1, payload.player2] : payload.players;
  if (!Array.isArray(rows) || !rows.length) return null;
  const ids = new Set();
  const people = [];
  for (const row of rows) {
    if (
      !row?.userId ||
      ids.has(row.userId) ||
      !row.username?.trim() ||
      !Number.isSafeInteger(row.chips) ||
      row.chips < 0
    )
      return null;
    ids.add(row.userId);
    const avatar = row.avatar || seats.find((p) => p?.id === row.userId)?.avatar;
    people.push({ userId: row.userId, username: row.username, chips: row.chips, avatar });
  }
  return heads ? people : people.sort((a, b) => b.chips - a.chips);
}
export async function tournamentRoster(kind, event, tournamentId, seats, supabase) {
  const people = readEvent(kind, event, tournamentId, seats);
  if (!people) return null;
  const missing = people.filter((p) => !p.avatar);
  if (missing.length) {
    const { data, error } = await supabase
      .from('profiles')
      .select('id,arena_avatar_url')
      .in(
        'id',
        missing.map((p) => p.userId)
      );
    if (error) throw error;
    const byId = new Map(data.map((x) => [x.id, x.arena_avatar_url]));
    for (const p of missing) p.avatar = byId.get(p.userId);
  }
  return people;
}
