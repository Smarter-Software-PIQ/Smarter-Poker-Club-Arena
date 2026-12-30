import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { hasOpenSilhouette, customPortraitSource } from '../../src/lib/customPortraits';
import { foregroundContours, transparentPortraits } from '../../src/lib/portraitCatalog';
import {
  getAvatarWithFallback,
  OFFLINE_POKER_AVATAR,
  seatPortraitSource,
} from '../../src/utils/avatarGenerator';

describe('poker portrait backdrops', () => {
  it('binds each reviewed shape to one scalable mask and keeps clear art separate', () => {
    const css = readFileSync('src/styles/customPortraits.css', 'utf8');
    expect(foregroundContours.size).toBe(23);
    expect(transparentPortraits.size).toBe(143);
    for (const id of foregroundContours) {
      expect(transparentPortraits.has(id)).toBe(false);
      expect(css).toContain(`img[src$='#sp-contour-${id}']`);
    }
    expect(css.match(/fill-rule='evenodd'/g)).toHaveLength(foregroundContours.size);
    expect(readFileSync('src/styles/club-engine.css', 'utf8')).toMatch(
      /#sp-check-alpha[^}]*visibility: hidden/
    );
  });
  it('never trusts a pasted mask, a new storage key or an offsite image on the felt', () => {
    const upload =
      'https://kuklfnapbkmacvwxktbh.supabase.co/storage/v1/object/public/custom-avatars/generated/new.png';
    for (const src of [
      upload,
      upload + '#sp-contour-1',
      'https://example.com/avatars/table/free_fox.webp',
    ]) {
      const resolved = getAvatarWithFallback(src, 'seed', 'Player', 80);
      expect(customPortraitSource(seatPortraitSource(resolved))).toMatch(/#sp-check-alpha$/);
    }
    const fox = getAvatarWithFallback('/avatars/free/fox.webp', 'p', 'P');
    expect(seatPortraitSource(fox)).toBe(fox);
  });
  it('rejects opaque, empty, and nearly opaque exports and accepts an isolated silhouette', () => {
    const bytes = new Uint8ClampedArray(64 * 64 * 4);
    expect(hasOpenSilhouette(bytes, 64)).toBe(false);
    bytes.fill(255);
    bytes[3] = 0;
    expect(hasOpenSilhouette(bytes, 64)).toBe(false);
    for (let i = 0; i < 64 * 64; i++) {
      if (i % 64 < 18 || i % 64 >= 46) bytes[i * 4 + 3] = 0;
    }
    expect(hasOpenSilhouette(bytes, 64)).toBe(true);
  });
  it('removes the painted square from older suit icons without losing their color', () => {
    const old =
      'data:image/svg+xml,' +
      encodeURIComponent(
        '<svg><rect width="128" fill="#ef4444"/><text fill="#ffffff">♠</text></svg>'
      );
    const current = decodeURIComponent(getAvatarWithFallback(old, 'p', 'Player'));
    expect(current).toContain('fill="#ef4444">♠');
    expect(current).not.toContain('<rect');
    expect(decodeURIComponent(OFFLINE_POKER_AVATAR)).not.toContain('<circle');
  });
});
