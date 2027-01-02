const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Whose events the starting-soon read asks for: the player's own clubs, and
 * the unions those clubs play in (a union's events are booked on the union).
 * Anything that is not an id is left out rather than written into a filter.
 */
export function startingSoonScopeFilter(
  clubIds: readonly string[],
  unionIds: readonly string[]
): string {
  const clubs = clubIds.filter((id) => UUID.test(id));
  const unions = unionIds.filter((id) => UUID.test(id));
  return [
    `club_id.in.(${clubs.join(',')})`,
    unions.length > 0 ? `union_id.in.(${unions.join(',')})` : null,
  ]
    .filter(Boolean)
    .join(',');
}
