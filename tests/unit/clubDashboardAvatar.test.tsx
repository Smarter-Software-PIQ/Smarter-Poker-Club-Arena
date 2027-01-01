import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import ClubDashboardAvatar from '../../src/components/club/ClubDashboardAvatar';
import { RETIRED_ANIMAL_CLUB_LOGO_FILES } from '../../src/utils/clubLogo';

describe('Club Dashboard Avatar', () => {
  it('replaces an unavailable stored logo with the club initial', () => {
    render(<ClubDashboardAvatar src="/missing-logo.png" name="Club JAQK" />);
    fireEvent.error(screen.getByRole('img', { name: 'Club JAQK' }));
    expect(screen.queryByRole('img')).toBeNull();
    expect(screen.getByText('C')).toBeTruthy();
  });

  it('tries a changed logo after the previous source failed', () => {
    const { rerender } = render(<ClubDashboardAvatar src="/old.png" name="Club JAQK" />);
    fireEvent.error(screen.getByRole('img'));
    rerender(<ClubDashboardAvatar src="/new.png" name="Club JAQK" />);
    expect(screen.getByRole('img').getAttribute('src')).toBe('/new.png');
  });

  it.each(RETIRED_ANIMAL_CLUB_LOGO_FILES)(
    'shows the initial, never the animal, for a club still saved with %s',
    (file) => {
      render(
        <ClubDashboardAvatar
          src={`https://smarter.poker/hub/club-arena/club-logos/${file}`}
          name="Club JAQK"
        />
      );
      expect(screen.queryByRole('img')).toBeNull();
      expect(screen.getByText('C')).toBeTruthy();
    }
  );

  it('still draws a kept crest', () => {
    render(<ClubDashboardAvatar src="/club-logos/preset-19.webp" name="Club JAQK" />);
    expect(screen.getByRole('img').getAttribute('src')).toBe('/club-logos/preset-19.webp');
  });

  it('uses the current club initial when no logo is configured', () => {
    const { rerender } = render(<ClubDashboardAvatar name="Club JAQK" />);
    expect(screen.getByText('C')).toBeTruthy();
    rerender(<ClubDashboardAvatar name="Shark Club" />);
    expect(screen.getByText('S')).toBeTruthy();
  });
});

describe('a logo above the fold', () => {
  it('loads at once with priority and lazily otherwise', () => {
    const { container, rerender } = render(
      <ClubDashboardAvatar src="https://cdn.example/club-logos/a.png" name="Kings Club" priority />
    );
    expect(container.querySelector('img')).toHaveAttribute('loading', 'eager');
    rerender(<ClubDashboardAvatar src="https://cdn.example/club-logos/a.png" name="Kings Club" />);
    expect(container.querySelector('img')).toHaveAttribute('loading', 'lazy');
  });
});
