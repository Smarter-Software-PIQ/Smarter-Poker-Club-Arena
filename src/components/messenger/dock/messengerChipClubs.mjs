import { dockId } from './messengerDock.mjs';

export const STAFF = ['owner', 'co_owner', 'admin'];
const ROLES = [...STAFF, 'super_agent', 'agent', 'sub_agent'];

/**
 * The clubs in which the signed-in person may send chips to this one, and this one is an active
 * member. The server decides, with the cashier's own checks. A list that cannot be read is an
 * error, never an empty list.
 */
export async function loadChipClubs(db, bearer, peer) {
  const { data, error } = await db
    .rpc('fn_messenger_chip_clubs', { p_peer: peer })
    .setHeader('Authorization', bearer)
    .abortSignal(AbortSignal.timeout(30000));
  if (error || !Array.isArray(data)) throw new Error('The Clubs Could Not Be Read');
  return data.map((row) => {
    if (!dockId(row?.club_id) || typeof row.name !== 'string' || !ROLES.includes(row.role))
      throw new Error('The Clubs Could Not Be Read');
    return {
      id: row.club_id,
      name: row.name,
      role: row.role,
      keys: [row.club_id, row.code, row.slug].filter((key) => key != null).map(String),
    };
  });
}

/** The club in a page's address: an id, a six-digit code or a slug. */
export function clubInPath(pathname) {
  const key = /\/clubs\/([^/?#]+)/.exec(pathname || '')?.[1];
  try {
    return key ? decodeURIComponent(key).toLowerCase() : null;
  } catch {
    return null;
  }
}

/**
 * The club the buttons open on. One club is that club. Of several, the club this chat belongs to,
 * then the club whose page is open. Otherwise none: the sender chooses, and nothing is guessed.
 */
export function openingClub(clubs, { chatClubId, pathname } = {}) {
  if (clubs.length === 1) return clubs[0].id;
  for (const key of [chatClubId, clubInPath(pathname)]) {
    const club = key && clubs.find(({ keys }) => keys.some((k) => k.toLowerCase() === key));
    if (club) return club.id;
  }
  return null;
}
