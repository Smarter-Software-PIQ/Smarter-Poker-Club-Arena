/**
 * The address the global header portrait renders for a stored avatar value.
 *
 * Library art is stored in profiles.arena_avatar_url as a relative
 * `/avatars/...` path. Those files live on the World Hub origin, not on Club
 * Arena's static origin, so since #13267 (2026-12-12) GlobalHeader prefixes the
 * World Hub origin before rendering. Every other value renders as stored.
 *
 * Production specs derive their expected header `src` from here, and
 * tests/unit/theHeaderPortraitSpecExpectsWhatTheHeaderRenders.test.tsx renders
 * the real GlobalHeader against this function before merge. If the header's
 * resolution changes, that unit test fails first; change both together.
 *
 * Pure on purpose: no Playwright import, so vitest can load it.
 */
export const HEADER_PORTRAIT_HUB_ORIGIN = 'https://smarter.poker';

export function expectedHeaderPortraitSrc(storedUrl: string): string {
  return storedUrl.startsWith('/avatars/')
    ? `${HEADER_PORTRAIT_HUB_ORIGIN}${storedUrl}`
    : storedUrl;
}
