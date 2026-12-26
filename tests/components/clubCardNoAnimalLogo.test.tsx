/**
 * NO ANIMAL CLUB LOGO ON A CLUB CARD (Dan 2026-12-24)
 *
 * A club created with one of the retired animal crests still has that path in
 * clubs.logo_url, and its baked club card (card_image_url) was composed from
 * the same crest. The card draws neither: it falls back exactly as if the club
 * had no logo, while any other logo and its baked card still render.
 */
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ClubCardPanel } from '@/components/club/ClubCardPanel';
import { RETIRED_ANIMAL_CLUB_LOGO_FILES } from '@/utils/clubLogo';

const base = {
  clubName: 'KINGS',
  totalMembers: 12,
  clubLevel: 2,
  activePlayers: 3,
  clubId: 424242,
};

describe('ClubCardPanel never draws a retired animal crest', () => {
  it.each(RETIRED_ANIMAL_CLUB_LOGO_FILES)('draws no logo and no baked card for %s', (file) => {
    const { container } = render(
      <ClubCardPanel
        {...base}
        logoUrl={`https://smarter.poker/hub/club-arena/club-logos/${file}`}
        cardImageUrl="https://x.supabase.co/storage/v1/object/public/club-cards/424242.webp"
      />
    );
    expect(container.querySelector('.club-card-viewport-logo')).toBeNull();
    expect(container.querySelector('.club-card-viewport-img')).toBeNull();
    expect(container.innerHTML).not.toContain(file);
  });

  it('still draws a kept crest and the baked card made from it', () => {
    const { container, rerender } = render(
      <ClubCardPanel {...base} logoUrl="/club-logos/preset-19.webp" />
    );
    expect(container.querySelector('.club-card-viewport-logo')?.getAttribute('src')).toBe(
      '/club-logos/preset-19.webp'
    );
    rerender(
      <ClubCardPanel
        {...base}
        logoUrl="/club-logos/preset-19.webp"
        cardImageUrl="https://x.supabase.co/card.webp"
      />
    );
    expect(container.querySelector('.club-card-viewport-img')?.getAttribute('src')).toBe(
      'https://x.supabase.co/card.webp'
    );
  });
});
