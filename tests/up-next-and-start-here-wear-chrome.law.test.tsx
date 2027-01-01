// @vitest-environment happy-dom
/**
 * LAW: UP NEXT AND START HERE WEAR CHROME, AND START HERE HAS NO STACKED BOXES.
 *
 * Owner, 2026-12-31: "I HATE STACKED BOXES LIKE THIS"; standing rule: nothing
 * flat, generic or cheap, every control has the chrome depth of the rest of
 * Club Arena.
 *
 * Both surfaces shipped on 2026-12-31 looking plain. Up Next copied the Earn
 * Diamonds line (`lobby/EasyTaskOffer.css`): underlined blue link text on a
 * bare strip. Start Here put its Register keys and a full-width Not Now box in
 * one `arena-switch` block under its rows. This pins the rebuilt shape:
 *
 *   - Up Next is a chrome case of chrome ledger rows; the row is a button, it
 *     has no anchor, no underline and no bare transparent fill;
 *   - Start Here gives each row at most one key, beside the link and never in
 *     it, and is dismissed by one close key in its header, never by a box of
 *     its own under the rows.
 *
 * What either surface may DO is pinned elsewhere
 * (tests/a-prompt-offers-and-never-moves-the-player.law.test.tsx,
 * tests/unit/tournamentStartHere.test.tsx).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const USER = '11111111-2222-4333-8444-555555555555';
const readUpNextEvents = vi.fn();
vi.mock('../src/services/upNextEventsFeed', () => ({
  readUpNextEvents: (...args: unknown[]) => readUpNextEvents(...args),
}));
vi.mock('../src/lib/authUtils', () => ({ readLocalSession: () => ({ userId: USER }) }));
vi.mock('../src/utils/errorReporter', () => ({ reportError: vi.fn() }));

import UpNextEvents from '../src/components/tournament/UpNextEvents';
import TournamentStartHere from '../src/pages/tournament/TournamentStartHere';
import type { StartHereRow } from '../src/pages/tournament/startHereSelection';

const ROOT = join(__dirname, '..');
const read = (file: string) => readFileSync(join(ROOT, file), 'utf8');
const css = (file: string) => read(file).replace(/\/\*[\s\S]*?\*\//g, '');
const UP_NEXT_CSS = 'src/components/tournament/UpNextEvents.css';
const START_HERE = 'src/pages/tournament/TournamentStartHere.tsx';
const START_HERE_CSS = 'src/pages/tournament/TournamentStartHere.css';

afterEach(() => {
  cleanup();
  readUpNextEvents.mockReset();
});

describe('Up Next is chrome rows, not link text', () => {
  it('renders each event as one button row in a list, with no anchor', async () => {
    readUpNextEvents.mockResolvedValue([
      { id: 'a', name: 'nightly 35k (NLH)', price: 35, startsAtMs: Date.now() + 720_000 },
      { id: 'b', name: '3 chip turbo (NLH)', price: 3, startsAtMs: Date.now() + 2_820_000 },
    ]);
    render(
      <UpNextEvents
        tournamentId="played"
        userId={USER}
        playedPrice={20}
        formatPrice={String}
        onOpen={vi.fn()}
      />
    );
    await screen.findByRole('button', { name: /3 Chip Turbo/ });
    const block = document.querySelector('.up-next');
    expect(block).toBeTruthy();
    expect(block!.querySelector('a')).toBeNull();
    const rows = block!.querySelectorAll('.up-next__rows > li > button.up-next__row');
    expect(rows).toHaveLength(2);
    expect(block!.querySelectorAll('button')).toHaveLength(2);
    for (const row of rows) {
      expect(row.querySelector('.up-next__copy strong')?.textContent).toBeTruthy();
      expect(row.querySelector('.up-next__copy small')?.textContent).toContain('Buy-In');
      expect(row.querySelector('.up-next__go[aria-hidden="true"]')).toBeTruthy();
    }
    expect(block!.querySelector('.up-next__title')?.textContent).toBe('Up Next');
  });

  it('its sheet paints chrome art on the case, the row and the key, and never a link', () => {
    const sheet = css(UP_NEXT_CSS);
    const rule = (selector: string) => {
      const at = sheet.indexOf(`\n${selector} {`);
      expect(at, selector).toBeGreaterThanOrEqual(0);
      return sheet.slice(at, sheet.indexOf('}', at));
    };
    expect(rule('.up-next')).toMatch(/border-image-source:\s*url\([^)]*chrome-case\.webp/);
    expect(rule('.up-next__row')).toMatch(/border-image:\s*url\([^)]*chrome-row\.webp/);
    expect(rule('.up-next__row')).toMatch(/min-height:\s*5[0-9]px/);
    expect(rule('.up-next__go')).toMatch(/border-image:\s*url\([^)]*chrome-stat\.webp/);
    expect(sheet).toMatch(/chrome-active\.webp/);
    // The first version's whole look: underlined text on nothing.
    expect(sheet).not.toMatch(/text-decoration\s*:\s*underline|text-underline-offset/);
    expect(rule('.up-next__row')).not.toMatch(/background:\s*(transparent|none)/);
    expect(sheet).not.toMatch(/:hover/);
    // No green and no yellow, by name or by the repo's own tokens.
    expect(sheet).not.toMatch(/#(35d95a|40f573|c8ffd2|ffd700|f5c518)|\b(green|gold|yellow)\b/i);
  });
});

describe('Start Here has no stacked button boxes', () => {
  const event = (id: string, buyIn: number): StartHereRow => ({
    id,
    name: id,
    buyIn,
    status: 'REGISTERING',
    startTime: new Date(Date.now() + 3_600_000).toISOString(),
    startsWhenFull: false,
    isRegistered: false,
    started_at: null,
    current_level: 0,
    late_reg_levels: 11,
    late_reg_mins: 0,
    prize_pool_finalized: false,
  });

  it('every key sits in its own row or in the header, at most one per row', () => {
    render(
      <MemoryRouter>
        <div className="arena-workspace">
          <TournamentStartHere
            picks={{
              free: { row: event('Free Buy', 0), openNow: false },
              paid: { row: event('3 Chip Turbo', 3), openNow: false },
            }}
            canRegister
            titleOf={(row) => row.name}
            priceOf={(row) => String(row.buyIn)}
            clockOf={() => '10:00 PM'}
            onRegister={vi.fn()}
            onDismiss={vi.fn()}
          />
        </div>
      </MemoryRouter>
    );
    const strip = document.querySelector('[data-lobby-start-here]')!;
    const rows = Array.from(strip.querySelectorAll('.arena-ops-rows > li'));
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.querySelectorAll('button').length).toBeLessThanOrEqual(1);
      expect(row.querySelectorAll('a')).toHaveLength(1);
      expect(row.querySelector('a button, button a')).toBeNull();
    }
    // Every button is a row's key or the one close key in the header.
    const buttons = Array.from(strip.querySelectorAll('button'));
    const close = buttons.filter((b) => b.closest('.tl-start-here__head'));
    expect(close).toHaveLength(1);
    expect(close[0].getAttribute('aria-label')).toBe('Dismiss Start Here');
    expect(close[0].textContent).toBe('');
    expect(buttons.filter((b) => !b.closest('li') && !b.closest('.tl-start-here__head'))).toEqual(
      []
    );
    // No block of keys under the rows: the list is the strip's last child.
    expect(strip.lastElementChild?.tagName).toBe('UL');
    expect(strip.querySelectorAll('.arena-ops-primary')).toHaveLength(1);
  });

  it('the source offers no Not Now box, and the close key is a fixed square', () => {
    const src = read(START_HERE).replace(/\/\*[\s\S]*?\*\//g, '');
    expect(src).not.toMatch(/Not Now|Register \{kind\}|Register (Free|Paid)/);
    expect(src.match(/onClick=\{onDismiss\}/g)).toHaveLength(1);
    const sheet = css(START_HERE_CSS);
    const close = sheet.slice(sheet.indexOf('.tl-start-here__close > button'));
    const body = close.slice(0, close.indexOf('}'));
    expect(body).toMatch(/width:\s*44px/);
    expect(body).toMatch(/height:\s*44px/);
    expect(body).toMatch(/flex:\s*none/);
    expect(sheet).not.toMatch(/:hover/);
    // Layout only: the sheet brings no fill, radius or shadow of its own.
    expect(sheet).not.toMatch(/gradient|border-radius|box-shadow/);
    for (const line of sheet.split('\n').filter((l) => /\{\s*$/.test(l) && !l.startsWith('@'))) {
      if (/^\s*\./.test(line)) expect(line.trim(), line).toMatch(/^\.arena-workspace/);
    }
  });
});
