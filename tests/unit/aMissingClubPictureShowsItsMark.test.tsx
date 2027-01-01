import { readFileSync, readdirSync } from 'node:fs';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import ClubLogoImage from '../../src/components/club/ClubLogoImage';

// January 1, 2027: a club's saved picture can outlive its file.
describe("a club picture whose file is gone shows the club's own mark", () => {
  it('swaps to the mark when it does not load, and tries a new address again', () => {
    const { container, rerender } = render(<ClubLogoImage src="/a.webp" fallback={<b>K</b>} />);
    const picture = () => container.querySelector('img');
    expect(picture()?.getAttribute('src')).toBe('/a.webp');
    fireEvent.error(picture()!);
    expect(picture()).toBe(null);
    expect(screen.getByText('K')).toBeTruthy();
    rerender(<ClubLogoImage src="/b.webp" fallback={<b>K</b>} />);
    expect(picture()?.getAttribute('src')).toBe('/b.webp');
    rerender(<ClubLogoImage src={null} fallback={<b>K</b>} />);
    expect(picture()).toBe(null);
  });

  it('is how every page draws one: no club logo goes into a bare img', () => {
    const bare = (readdirSync('src', { recursive: true }) as string[])
      .filter((file) => file.endsWith('.tsx'))
      .flatMap((file) => {
        const source = readFileSync(`src/${file}`, 'utf8');
        if (!source.includes('resolveClubLogoUrl')) return [];
        return [...source.matchAll(/<img\b[\s\S]*?\/>/g)]
          .map(([tag]) => tag)
          .filter((tag) => /src=\{[^}]*(?:logo|club\.)/i.test(tag) && !tag.includes('onError'))
          .filter((tag) => !/MEDIA_BASE|BASE_URL|banner_url/.test(tag))
          .map((tag) => `${file}: ${tag.slice(0, 80)}`);
      });
    expect(bare).toEqual([]);
  });
});
