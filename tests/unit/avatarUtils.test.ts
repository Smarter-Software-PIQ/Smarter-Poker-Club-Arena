/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  UNIT TESTS — avatarUtils
 * ═══════════════════════════════════════════════════════════════════════════════
 */
import { describe, it, expect } from 'vitest';
import { resolveAvatarDisplay, getInitials } from '../../src/utils/avatarUtils';
import { AVATAR_ART_REVISION } from '../../src/lib/avatarArtRevision';
import { generateAvatarSvg, generateDefaultAvatar } from '../../src/utils/avatarGenerator';

const NINJA_URL = `https://smarter.poker/avatars/table/free_ninja@2x.webp?art=${AVATAR_ART_REVISION}`;

describe('resolveAvatarDisplay', () => {
  it('should return an external URL unchanged when provided', () => {
    const result = resolveAvatarDisplay('https://example.com/avatar.png');
    expect(result).toBe('https://example.com/avatar.png');
  });

  it('should normalize relative /avatars/table/* paths to the World Hub origin with art revision', () => {
    expect(resolveAvatarDisplay('/avatars/table/free_ninja@2x.webp', 'user-1')).toBe(NINJA_URL);
    expect(
      resolveAvatarDisplay('/avatars/table/custom_slacky_14b3e77af33d@2x.webp', 'slacky')
    ).toBe('https://smarter.poker/avatars/table/custom_slacky_14b3e77af33d@2x.webp');
  });

  it('should return Shadow Ninja (never DiceBear) for null, undefined, or empty URLs', () => {
    for (const empty of [null, undefined, '', '   ']) {
      const result = resolveAvatarDisplay(empty, 'user-123');
      expect(result).toBe(NINJA_URL);
      expect(result).not.toContain('dicebear');
    }
  });

  it('should upgrade legacy generated letter-monogram SVGs to Shadow Ninja', () => {
    expect(resolveAvatarDisplay(generateAvatarSvg('user-1', 'Slacky'), 'user-1')).toBe(NINJA_URL);
    expect(resolveAvatarDisplay(generateDefaultAvatar(), 'user-2')).toBe(NINJA_URL);
  });
});

describe('getInitials', () => {
  it('should return initials from a full name', () => {
    expect(getInitials('John Doe')).toBe('JD');
  });

  it('should return single initial for single name', () => {
    const initials = getInitials('John');
    expect(initials.length).toBeLessThanOrEqual(2);
    expect(initials).toContain('J');
  });

  it('should return fallback for null', () => {
    const result = getInitials(null);
    expect(typeof result).toBe('string');
  });

  it('should return fallback for undefined', () => {
    const result = getInitials(undefined);
    expect(typeof result).toBe('string');
  });

  it('should return fallback for empty string', () => {
    const result = getInitials('');
    expect(typeof result).toBe('string');
  });
});
