/**
 * SMART FIND FOR A FRIEND LIST (Dan, 2027-01-01): "there should be a search bar
 * to manually start typing with smart find, that starts recommending after the
 * first 2 letters. right now there is only a drop down and I have to scroll
 * through 1000+ names."
 *
 * The list is read when the first letter is typed, then this ranks it locally on every key.
 * Order: the name itself, a name that starts with the text, a name whose words
 * (or player number) start with what was typed, then the text anywhere inside.
 * A one-letter slip is forgiven only when nothing matches as typed, so a
 * near-miss never sits beside the real answer on a form that sends diamonds.
 */

/** Suggestions start here: Dan's "after the first 2 letters". */
export const FRIEND_SEARCH_MIN = 2;
/** A slip in a shorter word matches half the list. */
const FUZZY_MIN = 4;

export interface SearchableFriend {
  id: string;
  name: string;
}

/** Lowercase, accents off, split on everything that is not a letter or digit. */
function wordsOf(text: string): string[] {
  return (
    text
      .normalize('NFKD')
      .replace(/\p{M}/gu, '')
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? []
  );
}

/** How many letters or digits were typed; spaces and symbols do not count. */
export function friendSearchLength(text: string): number {
  return Array.from(wordsOf(text).join('')).length;
}

/** True when one insert, delete, swap or wrong letter turns `a` into `b`. */
function withinOneSlip(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  const restA = a.slice(i);
  const restB = b.slice(i);
  return (
    restA.slice(1) === restB.slice(1) ||
    restA.slice(1) === restB ||
    restA === restB.slice(1) ||
    (restA[0] === restB[1] && restA[1] === restB[0] && restA.slice(2) === restB.slice(2))
  );
}

function startsWithinOneSlip(typed: string, word: string): boolean {
  return [typed.length - 1, typed.length, typed.length + 1].some((n) =>
    withinOneSlip(typed, word.slice(0, n))
  );
}

/** Every friend that matches, best first; ties keep the list's own order. */
export function searchFriends<T extends SearchableFriend>(
  friends: readonly T[],
  text: string
): T[] {
  const typedWords = wordsOf(text);
  const typed = typedWords.join('');
  if (friendSearchLength(text) < FRIEND_SEARCH_MIN) return [];

  const ranked: T[][] = [[], [], [], []];
  const slips: T[] = [];
  for (const friend of friends) {
    const words = wordsOf(friend.name);
    const whole = words.join('');
    // "River Rat (#1042)": the handle alone is what a full match means.
    const handle = wordsOf(friend.name.replace(/\s*\(#\d+\)\s*$/, '')).join('');
    if (handle === typed) ranked[0].push(friend);
    else if (whole.startsWith(typed)) ranked[1].push(friend);
    else if (typedWords.every((t) => words.some((w) => w.startsWith(t)))) ranked[2].push(friend);
    else if (typedWords.every((t) => whole.includes(t))) ranked[3].push(friend);
    // A player number is exact or it is somebody else: digits never slip.
    else if (
      typed.length >= FUZZY_MIN &&
      !/\d/.test(typed) &&
      [handle, ...words].some((w) => startsWithinOneSlip(typed, w))
    )
      slips.push(friend);
  }
  const found = ranked.flat();
  return found.length > 0 ? found : slips;
}
