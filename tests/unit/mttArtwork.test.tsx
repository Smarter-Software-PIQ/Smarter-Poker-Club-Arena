import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  MttArtwork,
  MTT_THEMES,
  mttTitle,
  resolveMttTheme,
} from '../../src/components/tournament/MttArtwork';
describe('scheduled event artwork', () => {
  it('resolves every asset to a different bundled URL', () => {
    expect(MTT_THEMES.length).toBeGreaterThanOrEqual(24);
    expect(new Set(MTT_THEMES.map((t) => t.src)).size).toBe(MTT_THEMES.length);
    MTT_THEMES.forEach((t) => expect(t.src).toBeTruthy());
  });
  it('keeps the same selection on all three surfaces and honors stored overrides', () => {
    for (const variant of ['card', 'details', 'signup'] as const) {
      const html = renderToStaticMarkup(
        <MttArtwork
          variant={variant}
          tournament={{
            name: 'Nightly 35K (NLH)',
            game_type: 'nlh',
            guaranteed_prize: 50000,
            buy_in_amount: 31.5,
            buy_in_fee: 3.5,
            mtt_artwork: { theme: 'shark', includeGuarantee: true },
          }}
        />
      );
      expect(html).toContain('data-theme="shark"');
      expect(html).toContain('Nightly 50K');
      expect(html).not.toContain('35K');
      if (variant === 'card') expect(html).toContain('35 Chips');
      if (variant !== 'signup') expect(html).toContain('50,000 Guaranteed');
    }
  });
  it('preserves flight and event numbers', () => {
    for (const [name, result] of [
      ['Flight 2', 'Flight 2 10K'],
      ['Nightly 5K (NLH)', 'Nightly 10K'],
      ['Deep - 1.5K GTD (NLH)', 'Deep 10K'],
    ])
      expect(
        mttTitle({ name, guaranteed_prize: 10000, mtt_artwork: { includeGuarantee: true } })
      ).toBe(result);
  });
  it('selects independent designs for recurring free buys', () => {
    expect(
      new Set(
        ['Morning', 'Midday', 'Afternoon', 'Prime Time', 'Midnight'].map(
          (day) => resolveMttTheme({ name: day + ' Free Buy (NLH)' }).id
        )
      ).size
    ).toBe(5);
  });
  it('ignores untrusted URLs, missing amounts, unknown themes and HTML', () => {
    const html = renderToStaticMarkup(
      <MttArtwork
        variant="card"
        tournament={{
          name: '<script>oops</script>',
          mtt_artwork: { theme: 'unknown', imageUrl: 'https://evil.example/a' },
        }}
      />
    );
    expect(html).not.toMatch(/evil.example|<script>|NaN|Guaranteed|0 Chips/);
  });
});
