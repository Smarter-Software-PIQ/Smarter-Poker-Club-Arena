import { statSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  RETIRED_ANIMAL_CLUB_LOGO_FILES,
  isRetiredClubLogo,
  clubLogoProblem,
  resolveClubLogoUrl,
} from '../../src/utils/clubLogo';

describe('resolveClubLogoUrl: a retired animal crest is no logo', () => {
  const forms = (file: string) => [
    `/club-logos/${file}`,
    `club-logos/${file}`,
    `/hub/club-arena/club-logos/${file}`,
    `https://smarter.poker/hub/club-arena/club-logos/${file}`,
    `https://ca-static.smarter.poker/club-logos/${file}?v=2`,
    `  /club-logos/${file}#x  `,
    `/club-logos/${file.replace('.webp', '.png')}`,
    `/CLUB-LOGOS/${file.toUpperCase()}`,
  ];

  it.each(RETIRED_ANIMAL_CLUB_LOGO_FILES)('returns null for every stored form of %s', (file) => {
    for (const url of forms(file)) {
      expect(isRetiredClubLogo(url), url).toBe(true);
      expect(resolveClubLogoUrl(url), url).toBeNull();
    }
  });

  it('retires exactly the wolf, lion, eagle, dragon, phoenix and chess knight', () => {
    expect([...RETIRED_ANIMAL_CLUB_LOGO_FILES]).toEqual([
      'preset-09.webp',
      'preset-10.webp',
      'preset-11.webp',
      'preset-12.webp',
      'preset-14.webp',
      'preset-15.webp',
    ]);
  });

  it('keeps every other crest and custom upload unchanged', () => {
    for (const url of [
      '/club-logos/preset-01.webp',
      'https://smarter.poker/hub/club-arena/club-logos/preset-19.webp',
      '/club-logos/preset-13.webp',
      '/club-logos/preset-109.webp',
      '/club-logos/preset-9.webp.bak',
      'https://x.supabase.co/storage/v1/object/public/club-logos/club-logos/abc-123.webp',
    ]) {
      expect(isRetiredClubLogo(url), url).toBe(false);
      expect(resolveClubLogoUrl(url), url).toBe(url);
    }
  });

  it('falls through to the next candidate and treats blanks as absent', () => {
    expect(resolveClubLogoUrl('/club-logos/preset-10.webp', '/u/own.png')).toBe('/u/own.png');
    expect(resolveClubLogoUrl('', '  ', null, undefined)).toBeNull();
    expect(resolveClubLogoUrl()).toBeNull();
    expect(resolveClubLogoUrl(' /u/own.png ')).toBe('/u/own.png');
  });
});

describe('clubLogoProblem tells the owner why the club shows its initial', () => {
  it('names a retired crest', () => {
    expect(clubLogoProblem('/club-logos/preset-09.webp', null, false)).toBe(
      'Your Saved Logo Is No Longer Offered. Upload A New One.'
    );
  });
  it('names an image that no longer loads, and only that image', () => {
    const url = 'https://cdn.example/club-logos/abc.png';
    expect(clubLogoProblem(url, url, false)).toBe(
      'Your Saved Logo Could Not Be Loaded. Upload A New One.'
    );
    expect(clubLogoProblem(url, 'https://cdn.example/other.png', false)).toBeNull();
  });
  it('says nothing with no saved logo or a new upload waiting', () => {
    expect(clubLogoProblem(null, null, false)).toBeNull();
    expect(clubLogoProblem('/club-logos/preset-09.webp', null, true)).toBeNull();
  });
});

describe('the Kings Club logo a screen draws', () => {
  it('is the light copy of the saved original, wherever the original is served from', () => {
    for (const base of ['/hub/club-arena', 'https://ca-static.smarter.poker', ''])
      expect(resolveClubLogoUrl(`${base}/images/kings-club-logo.png`)).toBe(
        `${base}/images/kings-club-logo-800.webp`
      );
    expect(statSync('public/images/kings-club-logo-800.webp').size).toBeLessThan(200_000);
    expect(resolveClubLogoUrl('https://x.co/my-kings-club-logo.png')).toBe(
      'https://x.co/my-kings-club-logo.png'
    );
  });
});
