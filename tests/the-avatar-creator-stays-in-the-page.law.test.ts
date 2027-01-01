import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? files(join(dir, entry.name))
      : /\.tsx?$/.test(entry.name)
        ? [join(dir, entry.name)]
        : []
  );
const code = (file: string) =>
  readFileSync(file, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');

describe('the avatar creator stays in the page', () => {
  it('no source file sends a player to the Hub avatar page or keeps the old launcher', () => {
    const offenders = files('src').filter((file) =>
      /openAvatarSelector|getHubAvatarUrl|\/hub\/avatars/.test(code(file))
    );
    expect(offenders).toEqual([]);
  });

  it('every table avatar control opens the in-page gallery', () => {
    const table = code('src/pages/TablePage.tsx');
    expect(table).toMatch(/case 'CHANGE_AVATAR':\s*setShowAvatarGallery\(true\)/);
    expect(table).toMatch(/onOpenAvatarPicker=\{\(\) => setShowAvatarGallery\(true\)\}/);
    expect(table).toMatch(/showAvatarGallery && isVisible[\s\S]{0,80}<AvatarGallery/);
  });

  it('the creator never leaves the page and applies only the receipt for its own preview', () => {
    const creator = code('src/components/customization/AvatarCreator.tsx');
    expect(creator).not.toMatch(/window\.open|openInBrowser|target=|location\.(?:href|assign)/);
    expect(creator).toMatch(/data\.avatar\.image_url !== preview\.url/);
    // The gallery table is written by the verified Hub save, never by the browser.
    expect(creator).not.toMatch(/custom_avatar_gallery'\)\s*\.(?:insert|upsert)/);
  });
});
