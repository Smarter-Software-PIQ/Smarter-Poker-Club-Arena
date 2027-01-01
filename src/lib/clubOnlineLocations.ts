/**
 * WHERE THIS CLUB'S MEMBERS ARE (Dan, 2026-12-31)
 *
 * Since the one answer (`ca_club_roster_live`, src/lib/clubLiveSeats.ts) the
 * locations ride with the live seats: this file makes no request of its own.
 * Each member the viewer may see has one structured value
 * (src/lib/memberLocation.ts): the label the card prints, the area, page and
 * detail, the table, how long idle, whether the report is current and when it
 * was said. A club whose owner turned locations off answers an empty map.
 */
import { watchClubMemberLocations } from './clubLiveSeats';
import { type MemberLocation, type MemberLocations } from './memberLocation';

export { ONLINE_LOCATIONS_RPC } from './clubLiveSeats';
export { currentLocationLabel } from './memberLocation';
export type { MemberLocation };

/** user id to where that member is. */
export type OnlineLocations = MemberLocations;

export function watchClubOnlineLocations(
  clubId: string,
  listener: (answer: OnlineLocations, showLocations: boolean) => void
): () => void {
  return watchClubMemberLocations(clubId, listener);
}
