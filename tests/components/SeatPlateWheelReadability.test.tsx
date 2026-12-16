import { describe, expect, it, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { WheelCabinet, WheelEntry } from '../../src/components/wheel/WheelCabinet';

const read = (path: string) => readFileSync(path, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const rules = (css: string, selector: string) =>
  [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter((match) => match[1].trim() === selector)
    .map((match) => match[2]);
afterEach(cleanup);

describe('player plates stay readable across the complete responsive cascade', () => {
  const css = read('src/components/table/SeatSlot.css');
  it('names and chip counts never return to the 8-10px phone sizes', () => {
    for (const [selector, floor] of [
      /* Dan 2026-12-13: "THE PLAYERS NAMES AND CHIP TOTALS ARE FAR TOO SMALL."
         The floors move up with the sizes: 14px names, 16px chip totals. */
      ['.seat__name', 0.875],
      ['.seat__stack', 1],
    ] as const) {
      const matches = rules(css, selector);
      expect(matches.length).toBeGreaterThan(0);
      for (const body of matches) {
        const size = body.match(/font-size:\s*(?:clamp\()?([\d.]+)rem/);
        expect(size, selector).not.toBeNull();
        expect(Number(size![1]), selector).toBeGreaterThanOrEqual(floor);
      }
    }
    const page = read('src/pages/TablePage.css');
    expect(rules(page, '.seat__name')).toEqual([]);
    expect(rules(page, '.seat__stack')).toEqual([]);
    // Cash dense rings keep their readable floors. Dan's 2026-12-15 tournament
    // direction supersedes their shorter opponent-only plate: every tournament
    // chair uses the hero's normal name, stack, padding and line reservations.
    const denseRules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(
      (match) =>
        /\.seat-wrapper:not\(\.seat-wrapper--hero\)\s+\.seat__(?:info|name|stack)$/.test(
          match[1].trim()
        ) && match[1].includes("[data-seats='10']")
    );
    expect(denseRules).toHaveLength(4);
    for (const [selector, body] of denseRules.map((match) => [match[1], match[2]])) {
      expect(selector).toContain('.table-page:where(:not(.table-page--tournament))');
      if (selector.trim().endsWith('.seat__name')) expect(body).toContain('font-size: 0.875rem;');
      if (selector.trim().endsWith('.seat__stack')) expect(body).toContain('font-size: 1rem;');
    }
  });
  it('tournament plates share the unchanged hero dimensions and remain readable after folding', () => {
    const shared = rules(css, '.table-page--tournament .table-scaler')[0];
    expect(shared).toContain('--sp-tournament-reference-avatar: clamp(50px');
    expect(shared).toContain('--sp-tournament-reference-hero-ratio: 1.3333');
    expect(shared).toContain('--sp-tournament-seat-width: max(');
    expect(shared).toContain('--sp-tournament-plate-width: min(');
    const seat = '.table-page.table-page--tournament .seat-wrapper .seat:not(.seat--empty)';
    expect(rules(css, seat)[0]).toMatch(/width:\s*var\(--sp-tournament-seat-width\)/);
    expect(rules(css, `${seat} > .seat__info`)[0]).toMatch(
      /width:\s*var\(--sp-tournament-plate-width\)/
    );
    const folded = rules(
      css,
      '.table-page.table-page--tournament .seat-wrapper .seat.seat--folded > .seat__info'
    )[0];
    expect(folded).toMatch(/opacity:\s*1;/);
    expect(folded).toMatch(/filter:\s*none;/);
    expect(folded).not.toMatch(/visibility|display|transform|scale/);
    // Top-cap compact height never overrides tournament plates; portrait 6-seat
    // and desktop landscape references remain intact; folded non-bust seats
    // carrying a player note marker stay above (0,7,0) leaf-dimming specificity.
    expect(
      rules(css, ':where(.table-page:not(.table-page--tournament)) .seat-wrapper--top .seat__info')
        .length
    ).toBe(1);
    expect(
      rules(
        css,
        ".table-page--tournament:not(.table-page--desktop-stage)[data-seats='6'] .table-scaler"
      )[0]
    ).toContain('--sp-tournament-reference-hero-ratio: 1');
    expect(
      rules(css, '.table-page--tournament.table-page--desktop-landscape .table-scaler')[0]
    ).toContain('--sp-tournament-reference-min-width: clamp(72px');
    expect(rules(css, '.table-page--tournament .seat__name')[0]).toMatch(/min-block-size:\s*1lh/);
    expect(rules(css, '.table-page--tournament .seat__stack')[0]).toMatch(/min-block-size:\s*1lh/);
    expect(rules(css, '.seat__stack')[0]).toMatch(/white-space:\s*nowrap/);
    expect(rules(css, '.seat__stack-text')[0]).toMatch(
      /font-size:\s*calc\(1em \* var\(--fit, 1\)\)/
    );
    const foldedNoted = rules(
      css,
      '.table-page.table-page--tournament\n  .seat-wrapper\n  .seat.seat--folded:not(:has(.seat__avatar--bust)):has(> .seat__avatar-wrap > .seat__note-marker)\n  > .seat__info'
    )[0];
    expect(foldedNoted).toMatch(/opacity:\s*1;/);
    expect(foldedNoted).toMatch(/filter:\s*none;/);
  });
  it('each plate fills its seat so wider names do not silently shrink the box', () => {
    expect(rules(css, '.seat__info')[0]).toMatch(/width:\s*100%/);
    for (const body of rules(css, '.seat__info')) {
      const height = body.match(/min-height:\s*(?:clamp\()?([\d.]+)px/);
      expect(height).not.toBeNull();
      // Owner-requested proportional mobile boxes retain room for two readable lines.
      expect(Number(height![1])).toBeGreaterThanOrEqual(40);
    }
  });
});

describe('Diamond Spins data and actions own separate layout space', () => {
  it('preserves live balances, explicit entry and a single paid action', () => {
    let stake = 0;
    render(
      <WheelCabinet
        title="Diamond Spins"
        titleId="wheel-title"
        bays={[
          { label: 'Diamonds', value: '471K' },
          { label: 'Club Chips', value: '2.6K' },
        ]}
        entry={
          <WheelEntry
            value={100}
            availableDiamonds={10000}
            disabled={false}
            onChange={(value) => {
              stake = value;
            }}
          />
        }
        primary={{ label: 'Spin 100', disabled: true, onClick: () => {} }}
      />
    );
    const list = screen.getByText('471K').closest('dl')!;
    expect(list.textContent).toContain('471K');
    expect(list.parentElement).toBe(
      screen.getByRole('button', { name: 'Spin 100' }).parentElement?.parentElement
    );
    expect(screen.getByRole('button', { name: 'Spin 100' })).toBeDisabled();
    // jsdom does not implement showModal. Keyboard and modal activation run in Chromium.
    screen.getByRole('dialog', { hidden: true }).setAttribute('open', '');
    fireEvent.change(screen.getByLabelText('Diamonds To Spin'), { target: { value: '375' } });
    expect(stake).toBe(375);
    fireEvent.click(screen.getByRole('button', { name: 'Max' }));
    expect(stake).toBe(10000);
    expect(screen.getByLabelText('Diamonds To Spin')).toHaveAccessibleDescription(
      'Available: 10,000'
    );
    expect(
      screen.getByRole('heading', { name: 'Diamond Spins' }).querySelector('img')
    ).toHaveAttribute('src', expect.stringMatching(/diamond-spins-badge\.webp$/));
    expect(screen.queryByRole('button', { name: /Run Off|Auto Spin/i })).toBeNull();
  });
});
