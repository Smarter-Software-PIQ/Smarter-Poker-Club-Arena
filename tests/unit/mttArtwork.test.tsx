import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  MttArtwork,
  MTT_THEMES,
  mttTitle,
  resolveMttTheme,
} from '../../src/components/tournament/MttArtwork';
describe('scheduled event artwork', () => {
  it('gives the Sunday 10K its rebuy scene without changing the Sunday 200 or custom art', () => {
    const event = { name: 'Sunday 10K Rebuy + Add-On (NLH)' };
    const rebuy = resolveMttTheme(event);
    const deep = resolveMttTheme({ name: 'Sunday 200 Deep Stack' });
    expect(rebuy.id).toBe('library-137');
    expect(rebuy.src).not.toBe(deep.src);
    expect(deep.id).toBe('major');
    expect(resolveMttTheme({ ...event, mtt_artwork: { theme: 'shark' } }).id).toBe('shark');
  });
  it('resolves every asset to a different bundled URL', () => {
    expect(MTT_THEMES.length).toBeGreaterThanOrEqual(174);
    expect(new Set(MTT_THEMES.map((t) => t.src)).size).toBe(MTT_THEMES.length);
    MTT_THEMES.forEach((t) => expect(t.src).toBeTruthy());
  });
  it('rotates a selected collection by UTC weekday or season and preserves fixed artwork', () => {
    const theme = MTT_THEMES.find((t) => t.category === 'Daily')!.id;
    const get = (rotation: string, start_time: string) =>
      resolveMttTheme({ name: 'Friday', start_time, mtt_artwork: { theme, rotation } });
    const first = '2026-12-01T12:00Z',
      second = '2026-12-02T12:00Z';
    expect(get('fixed', first).id).toBe(theme);
    expect(get('day', first).id).not.toBe(get('day', second).id);
    expect(get('day', first).id).toBe(get('day', '2026-12-08T12:00Z').id);
    expect(get('season', first).id).toBe(get('season', second).id);
    expect(get('season', first).id).not.toBe(get('season', '2027-01-01T12:00Z').id);
    expect(get('season', first).category).toBe('Daily');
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
            arena: null,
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
  it('gives the daily mystery bounty bespoke art and shows its stored guarantee', () => {
    const event = {
      name: '100 Chip Mystery Bounty (NLH)',
      guaranteed_prize: 40000,
      status: 'REGISTERING',
      is_mystery_bounty: true,
    };
    const previousName = { ...event, name: '100 Chip Mystery Bounty - 20K GTD (NLH)' };
    expect(resolveMttTheme(previousName)).toEqual(resolveMttTheme(event));
    // 25 chips every night since 2027-01-01: the same event keeps its art.
    expect(resolveMttTheme({ ...event, name: '25 Chip Mystery Bounty (NLH)' })).toEqual(
      resolveMttTheme(event)
    );
    expect(resolveMttTheme({ ...event, name: 'Sunday Mystery Bounty' }).id).not.toBe(
      'daily-100-chip-mystery-bounty'
    );
    expect(resolveMttTheme({ ...event, mtt_artwork: { theme: 'shark' } }).id).toBe('shark');

    for (const variant of ['card', 'details'] as const) {
      const html = renderToStaticMarkup(<MttArtwork variant={variant} tournament={event} />);
      expect(html).toContain('data-theme="daily-100-chip-mystery-bounty"');
      expect(html).toContain('40,000 Guaranteed');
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

it('keeps the featured layer independent from the scene on every surface', async () => {
  const { featuredObjects, objectName } =
    await import('../../src/components/tournament/mttObjects');
  expect(featuredObjects).toHaveLength(100);
  expect(new Set(featuredObjects).size).toBe(100);
  expect(new Set(featuredObjects.map((_, i) => objectName(i))).size).toBe(100);
  for (const variant of ['card', 'details', 'signup'] as const) {
    for (const feature of [1, 100]) {
      const html = renderToStaticMarkup(
        <MttArtwork
          variant={variant}
          tournament={{ name: 'Series', mtt_artwork: { theme: 'major', feature } }}
        />
      );
      expect(html).toContain(featuredObjects[feature - 1]);
      expect(html).toContain('data-theme="major"');
    }
    expect(
      renderToStaticMarkup(
        <MttArtwork
          variant={variant}
          tournament={{ name: 'Series', mtt_artwork: { feature: 101 } }}
        />
      )
    ).not.toContain('mtt-medallion');
  }
});

import { motionLayers, automaticMotion } from '../../src/components/tournament/mttStyles';
it('pairs ten scene effects with distinct highlights and keeps off explicit', () => {
  const labels = Array.from({ length: 30 }, (_, i) => motionLayers(i + 1)?.label);
  expect(labels).not.toContain(undefined);
  expect(new Set(labels).size).toBe(30);
  expect(motionLayers(0)).toBeUndefined();
  expect(motionLayers(31)).toBeUndefined();
  expect(automaticMotion('cancelled', {})).toBe(0);
  expect(automaticMotion('break', {})).toBe(0);
  expect(motionLayers(automaticMotion('completed', {}))?.overlay).toBe('Confetti');
  expect(motionLayers(automaticMotion('running', { name: 'Hyper Turbo' }))?.overlay).toBe(
    'Lightning'
  );
});
it('maps lobby completion and cancellation ahead of stale break flags', () => {
  for (const [status, stage] of [
    ['finished', 'completed'],
    ['COMPLETED', 'completed'],
    ['CANCELED', 'cancelled'],
    ['RUNNING', 'break'],
    ['LATE_REG', 'break'],
  ]) {
    expect(
      renderToStaticMarkup(
        <MttArtwork variant="card" tournament={{ name: 'Daily', status, on_break: true }} />
      )
    ).toContain('data-stage="' + stage + '"');
  }
});

import { mttCaption } from '../../src/utils/mttTitle';
it('adds searchable Spanish and Portuguese captions without changing names or amounts', () => {
  const t = {
    name: 'Nightly 35K (NLH)',
    guaranteed_prize: 50000,
    mtt_artwork: { includeGuarantee: true },
  };
  expect(mttCaption(t, 'es')).toBe('Nocturno 50K');
  expect(mttCaption(t, 'pt')).toBe('Noturno 50K');
  expect(mttCaption(t, '')).toBe('');
  expect(mttCaption({ name: 'Saturday Club Invitational' }, 'pt')).toBe('');
  expect(mttCaption({ name: 'Satellite Into Sunday 200 Deep Stack' }, 'es')).toBe(
    'Satélite A Domingo 200 Deep Stack'
  );
  expect(mttCaption({ name: '40 Chip Freezeout - 2.5K GTD (NLH)' }, 'pt')).toBe(
    '40 Fichas Freezeout - 2.5K GTD'
  );
  expect(mttTitle(t)).toBe('Nightly 50K');
});
it('uses the confirmed final table only during live play and gives the break clock priority', () => {
  for (const [status, on_break, stage] of [
    ['RUNNING', false, 'final_table'],
    ['late_reg', false, 'final_table'],
    ['running', true, 'break'],
    ['finished', false, 'completed'],
    ['CANCELLED', false, 'cancelled'],
    ['ANNOUNCED', false, 'announced'],
  ] as const)
    expect(
      renderToStaticMarkup(
        <MttArtwork
          variant="details"
          tournament={{ status, on_break, final_table_triggered: true, name: 'Daily' }}
        />
      )
    ).toContain('data-stage="' + stage + '"');
});
