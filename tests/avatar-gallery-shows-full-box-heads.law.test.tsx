/**
 * LAW: THE AVATAR GALLERY SHOWS LARGE, FULL-BOX HEADS.
 *
 * Dan, 2027-01-01: "these are tiny, they should be 3x the current size,
 * shouldn't be inside an oval, they should be inside there own full scale box
 * and these avatars aren't even accurate anymore, as we only display the heads
 * now."
 *
 * The gallery drew the full-body art in a 58px circle while the table had
 * moved to head-and-shoulders crops (seatPortrait.ts). Both now come from the
 * same window. A new art revision without rebuilt tiles fails here: run
 * `python3 scripts/build-avatar-heads.py <world-hub checkout>`.
 */
import { fireEvent, render } from '@testing-library/react';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AvatarHead } from '../src/components/customization/AvatarHead';
import { AVATAR_CROWN_TOP } from '../src/components/table/avatarCrownBounds';
import { seatPortrait } from '../src/components/table/seatPortrait';
import { AVATAR_ART_REVISION } from '../src/lib/avatarArtRevision';
import { avatarHeadTile } from '../src/lib/avatarHeads';

const ROOT = join(__dirname, '..');
const css = (name: string) =>
  readFileSync(join(ROOT, 'src/components/customization', name), 'utf8').replace(
    /\/\*[\s\S]*?\*\//g,
    ''
  );
const GALLERY = css('AvatarGallery.css');
const HEAD = css('AvatarHead.css');
const rule = (sheet: string, selector: string) => {
  const at = sheet.indexOf(`\n${selector} {`);
  expect(at, `${selector} is missing`).toBeGreaterThan(-1);
  return sheet.slice(at, sheet.indexOf('}', at));
};
const head = (url: string) => {
  const view = render(<AvatarHead url={url} seed="player" name="Player" alt="Player" />);
  return view.container.querySelector('img')!;
};

describe('avatar gallery heads', () => {
  it('ships a head tile for every library avatar at the current art revision', () => {
    const keys = Object.keys(AVATAR_CROWN_TOP)
      .filter((file) => /^(free|vip)_.*@2x\.webp$/.test(file))
      .map((file) => file.replace('@2x.webp', ''));
    expect(keys.length).toBeGreaterThanOrEqual(125);
    const missing = keys.filter(
      (key) =>
        !existsSync(join(ROOT, 'public/images/avatar-heads', AVATAR_ART_REVISION, `${key}.webp`))
    );
    expect(missing).toEqual([]);
  });

  it('finds the same tile however the avatar address is written', () => {
    const tile = avatarHeadTile('/avatars/vip/wolf.webp');
    expect(tile).toContain(`images/avatar-heads/${AVATAR_ART_REVISION}/vip_wolf.webp`);
    for (const url of [
      '/avatars/table/vip_wolf@2x.webp',
      'https://smarter.poker/avatars/table/vip_wolf@2x.webp?art=1',
      'https://x.supabase.co/storage/v1/object/public/social-media/avatars/vip_wolf.png',
    ])
      expect(avatarHeadTile(url), url).toBe(tile);
    expect(avatarHeadTile('/avatars/vip/not-an-avatar.webp')).toBeNull();
  });

  it('crops a portrait with no tile to the window the table uses', () => {
    const url = '/avatars/table/custom_kaelastacks_20261105.png';
    const crop = seatPortrait(url)!;
    const image = head(url);
    expect(parseFloat(image.style.height)).toBeCloseTo(100 / crop.height, 2);
    expect(parseFloat(image.style.top)).toBeCloseTo((-100 * crop.start) / crop.height, 2);
  });

  it('falls back to the cropped table art, then a real portrait, never a blank box', () => {
    const view = render(<AvatarHead url="/avatars/vip/wolf.webp" seed="p" name="W" alt="W" />);
    const image = () => view.container.querySelector('img')!;
    fireEvent.error(image());
    expect(image().src).toContain('/avatars/table/vip_wolf@2x.webp');
    expect(image().className).toContain('avatar-head__img--crop');
    fireEvent.error(image());
    expect(image().src).toContain('/avatars/table/free_ninja@2x.webp');
    fireEvent.error(image());
    fireEvent.error(image());
    expect(image().src).toMatch(/^data:image/);
  });

  it('puts two avatars to a row on every phone, each filling a square box', () => {
    expect(rule(GALLERY, '.ag-grid')).toContain('repeat(2, minmax(0, 1fr))');
    const phone = GALLERY.slice(GALLERY.indexOf('@media (max-width: 359px)'));
    expect(phone).not.toContain('.ag-grid');
    expect(rule(GALLERY, '.ag-item')).toMatch(/\n\s*padding: 0;/);
    expect(rule(HEAD, '.avatar-head')).toContain('width: 100%');
    expect(rule(HEAD, '.avatar-head')).toContain('aspect-ratio: 1');
  });

  it('never rounds an avatar back into a circle', () => {
    expect(HEAD).not.toContain('border-radius');
    for (const selector of ['.ag-preview__box', '.ag-item', '.ag-style__swatch'])
      expect(rule(GALLERY, selector), selector).not.toMatch(/border-radius: (?!0;)/);
  });
});
