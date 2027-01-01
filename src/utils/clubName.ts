/**
 * A CLUB NAME COMES FROM ITS OWNER (owner order, January 1, 2027). Create A Club
 * used to write "Poker Club" and eight characters of a request id when the name
 * was blank. The server holds the same pattern in
 * smarter_private.club_name_is_generated; tests/a-club-is-named-by-its-owner.law
 * .test.ts runs one list of names through both.
 */
const GENERATED_CLUB_NAME = /^\s*poker\s+club\s+[0-9a-f]{8}\s*$/i;

export const CLUB_NAME_MIN = 3;
export const CLUB_NAME_MAX = 30;

export function isGeneratedClubName(name: string | null | undefined): boolean {
  return GENERATED_CLUB_NAME.test(name ?? '');
}

/** Why this cannot be a club's name, in words the owner can act on; null when it can. */
export function clubNameProblem(name: string | null | undefined): string | null {
  const typed = (name ?? '').trim();
  if (!typed) return 'Type A Club Name To Continue';
  if (typed.length < CLUB_NAME_MIN) return 'Use At Least 3 Characters In The Club Name';
  if (typed.length > CLUB_NAME_MAX) return 'Use No More Than 30 Characters In The Club Name';
  if (isGeneratedClubName(typed)) return 'Choose Your Own Club Name';
  return null;
}
