import { versionedTableAvatarArt } from '../lib/avatarArtRevision';

/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * SVG Avatar Generator — Deterministic, poker-themed placeholder avatars
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Generates unique SVG data-URI avatars based on a seed string (avatar ID or
 * user display name). Each avatar gets a deterministic gradient background
 * and centered initials. Used as fallback when actual avatar images aren't
 * available.
 *
 * Features:
 * - Deterministic: same seed always produces same avatar
 * - Zero network requests (inline SVG data URI)
 * - Visually distinct: 24 hue slots × gradient variations
 * - Poker-themed color palette (dark, rich tones)
 */

// ── Color Generation ─────────────────────────────────────────────────────────

/** Simple string hash for deterministic color selection */
function hashString(str: string): number {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = (hash << 5) - hash + str.charCodeAt(i);
    hash |= 0; // Convert to 32-bit integer
  }
  return Math.abs(hash);
}

/** Generate a rich gradient pair from a seed */
function seedToColors(seed: string): { bg1: string; bg2: string; text: string } {
  const hash = hashString(seed);
  // 24 hue slots, spread evenly across the wheel
  const hue = (hash % 24) * 15;
  // Saturation: 55-80%, Lightness: 25-40% (dark, rich poker-table tones)
  const sat = 55 + (hash % 26);
  const light = 25 + ((hash >> 8) % 16);
  const hue2 = (hue + 30 + ((hash >> 4) % 30)) % 360;

  return {
    bg1: `hsl(${hue}, ${sat}%, ${light}%)`,
    bg2: `hsl(${hue2}, ${sat + 5}%, ${light + 8}%)`,
    text: light > 35 ? 'rgba(0,0,0,0.7)' : 'rgba(255,255,255,0.9)',
  };
}

// ── Initials Extraction ──────────────────────────────────────────────────────

/** Extract 1-2 character initials from a name */
function getInitials(name: string): string {
  const words = name
    .trim()
    .split(/[\s\-_]+/)
    .filter(Boolean);
  if (words.length === 0) return '?';
  if (words.length === 1) {
    return words[0].substring(0, 2).toUpperCase();
  }
  return (words[0][0] + words[words.length - 1][0]).toUpperCase();
}

// ── SVG Generation ───────────────────────────────────────────────────────────

/**
 * Generate an SVG avatar as a data URI string.
 * Deterministic: same seed+name always produces the same image.
 *
 * @param seed - Unique identifier (avatar ID, user ID, etc.)
 * @param name - Display name for initials
 * @param size - SVG viewBox size (default 128)
 * @returns data:image/svg+xml URI string
 */
export function generateAvatarSvg(seed: string, name: string, size = 128): string {
  const { bg1, bg2, text } = seedToColors(seed);
  const initials = getInitials(name);
  const fontSize = initials.length > 1 ? size * 0.38 : size * 0.48;
  const gradientId = `g${hashString(seed) % 9999}`;

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}">
  <defs>
    <linearGradient id="${gradientId}" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="${bg1}"/>
      <stop offset="100%" stop-color="${bg2}"/>
    </linearGradient>
  </defs>
  <rect width="${size}" height="${size}" rx="${size * 0.15}" fill="url(#${gradientId})"/>
  <text x="50%" y="52%" dominant-baseline="central" text-anchor="middle"
    font-family="system-ui,-apple-system,sans-serif" font-weight="600"
    font-size="${fontSize}" fill="${text}" letter-spacing="1">${initials}</text>
</svg>`;

  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

/**
 * Generate a default player avatar (gray with "?" icon) for broken-image/offline fallbacks
 */
export function generateDefaultAvatar(size = 128): string {
  return generateAvatarSvg('default-player', '?', size);
}

/** The World Hub serves the avatar library art (Club Arena is hosted under its origin) */
const HUB_ORIGIN = 'https://smarter.poker';

// The final three random bits of a player's UUID select one free portrait.
// Mirror the database assignment when a seat arrives before the profile.
// Anonymous surfaces with no player ID use the neutral library portrait.
const portraits = [
  'ninja',
  'fox',
  'knight',
  'cowboy',
  'lion',
  'pirate',
  'wizard',
  'samurai',
] as const;
export function assignedPokerAvatar(id: string): string {
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)) return DEFAULT_POKER_AVATAR_URL;
  return (
    '/avatars/table/free_' + portraits[parseInt(id.slice(-1), 16) % portraits.length] + '@2x.webp'
  );
}

export function missingPokerAvatar(value?: string | null): boolean {
  const url = value?.trim();
  return (
    !url ||
    isLegacyLetterAvatarSvg(url) ||
    /^(?:[a-z0-9?]{1,3}|null|undefined)$/i.test(url) ||
    /^(?:https?:)?\/\/(?:[a-z0-9-]+\.)*(?:dicebear\.(?:com|net)|ui-avatars\.com)(?:[/:]|$)/i.test(
      url
    )
  );
}

// Keep the entry lightweight. The table bundles the full offline portrait.
export const OFFLINE_POKER_AVATAR =
  'data:image/svg+xml,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><path fill="#e2efff" d="M32 9C28 18 12 24 12 35A11 11 0 0 0 30 43L25 54H39L34 43A11 11 0 0 0 52 35C52 24 36 18 32 9Z"/></svg>'
  );

export const DEFAULT_POKER_AVATAR_URL = '/avatars/table/free_ninja@2x.webp' as const;

/** Versioned absolute URL of the default Ninja poker avatar. */
export function getDefaultPokerAvatarUrl(): string {
  return versionedTableAvatarArt(`${HUB_ORIGIN}${DEFAULT_POKER_AVATAR_URL}`);
}

/**
 * Canonical `onError` handler for player avatar `<img>` elements.
 *
 * Swaps any broken avatar image to the Shadow Ninja default
 * (`getDefaultPokerAvatarUrl()`) once, guarding against infinite error loops
 * if the fallback asset itself cannot load (e.g., offline device). Never
 * replaces a player avatar with a letter-monogram SVG.
 */
export function handleAvatarImageError(event: {
  currentTarget?: EventTarget | null;
  target?: EventTarget | null;
}): void {
  const image =
    event.currentTarget instanceof HTMLImageElement
      ? event.currentTarget
      : event.target instanceof HTMLImageElement
        ? event.target
        : null;
  if (!image) return;
  const current = image.getAttribute('src');
  if (current === OFFLINE_POKER_AVATAR) return;
  image.removeAttribute('srcset');
  image.dataset.avatarFallbackApplied = '1';
  image.src =
    image.src === getDefaultPokerAvatarUrl() ? OFFLINE_POKER_AVATAR : getDefaultPokerAvatarUrl();
}

/**
 * Legacy generated letter/monogram avatars were stored as inline
 * `data:image/svg+xml` URIs before the Shadow Ninja default rolled out.
 * Distinguishes letter/monogram placeholders (`generateAvatarSvg` /
 * `generateDefaultAvatar`) from intentional non-alphanumeric poker-symbol
 * Quick Avatars (`composeQuickAvatar`, e.g. spade/heart/club/diamond) and
 * bare `<svg/>` test fixtures.
 */
export function isLegacyLetterAvatarSvg(url: string | null | undefined): boolean {
  if (typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (!/^data:image\/svg\+xml\b/i.test(trimmed)) return false;
  const commaIdx = trimmed.indexOf(',');
  if (commaIdx === -1) return true;
  const header = trimmed.slice(0, commaIdx);
  let body = trimmed.slice(commaIdx + 1);
  if (/;base64$/i.test(header)) {
    try {
      body = typeof atob === 'function' ? atob(body) : body;
    } catch {
      return true;
    }
  } else {
    try {
      body = decodeURIComponent(body);
    } catch {
      // Keep raw body when not percent-encoded
    }
  }
  if (/<linearGradient\b/i.test(body) && /letter-spacing=["']1["']/i.test(body)) {
    return true;
  }
  const textMatch = /<text\b[^>]*>([\s\S]*?)<\/text>/i.exec(body);
  if (textMatch) {
    const glyph = textMatch[1].replace(/<[^>]*>/g, '').trim();
    if (!glyph || /^[A-Za-z0-9?]{1,3}$/.test(glyph)) {
      return true;
    }
  }
  return false;
}

/**
 * Get an avatar URL with SVG fallback.
 *
 * `/avatars/free|vip/*.(png|webp)` paths ARE real assets — the avatar library the
 * World Hub ships under its public/ dir. Horses and players who equip a
 * library avatar store exactly these paths in profiles.avatar_url. They are
 * mapped to the table-optimized bust art (`/avatars/table/{tier}_{name}.png`).
 * (This function used to treat every /avatars/ path as broken and demote
 * library avatars to generated monograms at the table seats.)
 */
/**
 * Rewrite a Supabase Storage object URL to the image-transform endpoint so the
 * bytes that cross the wire match the box the avatar is drawn in.
 *
 * Dan 2026-08-20 (measured): uploaded avatars are served at whatever the user
 * picked. The owner account's is 1179x1509 / 263 KB and every seat draws it at
 * ~56px. Nine of those is 2.4 MB of avatar on ONE table. Through
 * /render/image/ at 112px the same picture is 3.5 KB.
 *
 * Only public Storage objects are rewritten. Data URIs (the generated SVG
 * fallbacks), Hub library art under /avatars/, SIGNED storage URLs (a
 * different path that the transform endpoint does not accept) and any
 * third-party URL are returned untouched — rewriting any of those would break
 * the image.
 *
 * Note this asks for a SQUARE crop (resize=cover, width == height). Every
 * avatar surface in the app is a square or circular box, which is what makes
 * that correct; it is not a general-purpose image resizer.
 */
export function sizedStorageUrl(url: string, px: number): string {
  if (!url.includes('/storage/v1/object/public/')) return url;
  const [base, query] = url.split('#', 1)[0].split('?');
  const rendered = base.replace('/storage/v1/object/public/', '/storage/v1/render/image/public/');
  // 2x the CSS box so it stays sharp on retina, capped: past ~256px the
  // transform stops being a saving for the sizes we actually draw.
  //
  // The Number.isFinite guard is not theoretical. Math.round(NaN) is NaN and
  // both clamps pass it straight through, so a caller handing us an undefined
  // or not-yet-measured size would have produced `width=NaN&height=NaN` —
  // a 400 from the transform endpoint and a broken avatar for every player at
  // the table. Today's callers pass literals; this is here so the next one
  // that passes a measured value cannot silently break them.
  const requested = Number.isFinite(px) ? Math.round(px * 2) : 128;
  const target = Math.min(512, Math.max(32, requested));
  // These portraits have individual crown offsets. A server-side square
  // crop loses hats and hair before either the table or preloader sees them.
  if (base.includes('/custom-avatars/generated/')) {
    const portrait = `width=${Math.max(384, target)}&resize=contain&quality=90`;
    return query ? `${rendered}?${query}&${portrait}` : `${rendered}?${portrait}`;
  }
  const params = `width=${target}&height=${target}&resize=cover&quality=80`;
  return query ? `${rendered}?${query}&${params}` : `${rendered}?${params}`;
}

export function getAvatarWithFallback(
  avatarUrl: string | null | undefined,
  seed: string,
  name: string,
  /** CSS pixel size the avatar is drawn at; enables storage-side resizing. */
  displayPx?: number
): string {
  const trimmed = avatarUrl?.trim();
  if (trimmed && !missingPokerAvatar(trimmed)) {
    if (trimmed.includes('/custom-avatars/')) {
      const source = trimmed.split('#', 1)[0];
      return (displayPx ? sizedStorageUrl(source, displayPx) : source) + pending;
    }
    if (trimmed.startsWith('data:image/svg+xml,')) {
      try {
        const svg = decodeURIComponent(trimmed.slice(trimmed.indexOf(',') + 1));
        const backing = /<rect [^>]*fill="(#[a-f0-9]{6})"[^>]*\/>/i.exec(svg);
        if (backing && svg.includes('<text ')) {
          const glyph = svg
            .replace(backing[0], '')
            .replace('fill="#ffffff"', 'fill="' + backing[1] + '"');
          return 'data:image/svg+xml,' + encodeURIComponent(glyph);
        }
      } catch {
        return getDefaultPokerAvatarUrl();
      }
    }
    // Preferences retain their stable catalog identity. Image requests use the
    // matching artwork revision and its 2x variant, so a cached old image cannot
    // be combined with newly measured bust gain and crown bounds.
    const lib = /^\/avatars\/(free|vip)\/([\w-]+)\.(?:png|webp)(?:[?#].*)?$/.exec(trimmed);
    if (lib) return versionedTableAvatarArt(`${HUB_ORIGIN}/avatars/table/${lib[1]}_${lib[2]}.webp`);
    // Any other Hub-relative avatar path (e.g. already table-optimized)
    if (trimmed.startsWith('/avatars/')) return versionedTableAvatarArt(`${HUB_ORIGIN}${trimmed}`);
    const versioned = versionedTableAvatarArt(trimmed);
    if (versioned !== trimmed) return versioned;
    // Full URL (Supabase storage custom avatars, etc.)
    return displayPx ? sizedStorageUrl(trimmed, displayPx) : trimmed;
  }
  return versionedTableAvatarArt(HUB_ORIGIN + assignedPokerAvatar(seed));
}

const pending = '#sp-check-alpha';

/** Auth/profile photos can be valid in a social card. On the felt only
 * table art and the vetted storage paths can bypass alpha qualification. */
export function seatPortraitSource(source: string): string {
  if (/^https:\/\/smarter\.poker\/avatars\/table\/[\w@.-]+\.(?:png|webp)(?:[?#]|$)/i.test(source))
    return source;
  return source.split('#', 1)[0] + pending;
}
