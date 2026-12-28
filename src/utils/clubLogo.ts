/**
 * NO ANIMAL CLUB LOGOS (Dan 2026-12-24)
 * ============================================================================
 * "For any and all pages that have an animal on them ... they need to be
 * removed and replaced with the other images that are saved."
 *
 * Six of the built-in club crests were animals: the wolf, lion, eagle,
 * dragon, phoenix and the chess knight (a horse head). Their files are gone
 * from `public/club-logos/` and neither club logo picker offers them, but a
 * club created before the change can still carry one of those paths in
 * `clubs.logo_url` / `clubs.avatar_url`. Every place that draws a club's logo
 * reads it through `resolveClubLogoUrl`, which treats a retired crest as no
 * logo, so the club shows its ordinary fallback (initial / suit) rather than
 * an animal or a broken image.
 */

/** Built-in crest files retired because they depict an animal. */
export const RETIRED_ANIMAL_CLUB_LOGO_FILES = [
  'preset-09.webp', // wolf
  'preset-10.webp', // lion
  'preset-11.webp', // eagle
  'preset-12.webp', // dragon
  'preset-14.webp', // phoenix
  'preset-15.webp', // chess knight (horse head)
] as const;

const RETIRED_PRESET_NUMBERS = new Set(
  RETIRED_ANIMAL_CLUB_LOGO_FILES.map((file) => Number(/\d+/.exec(file)![0]))
);

/** Matches a built-in crest path, from the app origin or the media base. */
const PRESET_PATH = /(?:^|\/)club-logos\/preset-(\d+)\.(?:webp|png|jpe?g)$/i;

/** True when `url` names one of the retired animal crests. */
export function isRetiredClubLogo(url: string | null | undefined): boolean {
  if (typeof url !== 'string') return false;
  const match = PRESET_PATH.exec(url.trim().split(/[?#]/)[0]);
  return Boolean(match && RETIRED_PRESET_NUMBERS.has(Number(match[1])));
}

/**
 * The Kings Club logo is saved as its 1254px original, 2.5 MB, and every screen that shows the club
 * drew it, a lobby card included. This is the same picture at the largest size a screen draws it.
 */
const lightCopy = (url: string): string =>
  url.replace(/\/images\/kings-club-logo\.png$/, '/images/kings-club-logo-800.webp');

/**
 * The club logo to draw: the first candidate that is a non-empty string and
 * not a retired animal crest, or null when there is none. Pass candidates in
 * preference order, e.g. `resolveClubLogoUrl(club.logo_url, club.avatar_url)`.
 */
export function resolveClubLogoUrl(...candidates: Array<string | null | undefined>): string | null {
  for (const candidate of candidates) {
    const url = typeof candidate === 'string' ? candidate.trim() : '';
    if (url && !isRetiredClubLogo(url)) return lightCopy(url);
  }
  return null;
}

/**
 * What is wrong with a club's saved logo, in words for its owner, or null
 * (Dan 2026-12-24). A retired crest and an image that no longer loads both
 * leave the club showing its initial everywhere; the owner is told why.
 */
export function clubLogoProblem(
  savedUrl: string | null | undefined,
  brokenUrl: string | null | undefined,
  hasPendingUpload: boolean
): string | null {
  if (hasPendingUpload || !savedUrl || !savedUrl.trim()) return null;
  const usable = resolveClubLogoUrl(savedUrl);
  if (!usable) return 'Your Saved Logo Is No Longer Offered. Upload A New One.';
  if (brokenUrl && brokenUrl === usable) {
    return 'Your Saved Logo Could Not Be Loaded. Upload A New One.';
  }
  return null;
}
