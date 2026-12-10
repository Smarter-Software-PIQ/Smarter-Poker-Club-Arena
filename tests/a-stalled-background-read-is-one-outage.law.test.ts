import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const reportError = vi.fn();
vi.mock('../src/utils/errorReporter', () => ({
  reportError: (...args: unknown[]) => reportError(...args),
}));

import {
  BACKGROUND_READ_REPORT_CEILING_MS,
  __resetBackgroundReadOutagesForTests,
  backgroundReadOutage,
  isNetworkStall,
} from '../src/lib/backgroundReadOutage';
import { RequestDeadlineError } from '../src/utils/requestDeadline';

/**
 * LAW: a background read that cannot reach the server is one outage, not one
 * error per poll (2026-12-10). Production Dec 6-10 filed ~450 rows from the
 * tournament ticker, satellite cards and details page, every one from a player
 * whose own network was down while the queries ran in 0.07-3 ms.
 */

const stall = () => new RequestDeadlineError(12_000);
const refused = () => ({ code: '42501', message: 'permission denied for table tournaments' });

function setVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
}
function setOnline(online: boolean) {
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => online });
}

beforeEach(() => {
  reportError.mockReset();
  __resetBackgroundReadOutagesForTests();
  setVisibility('visible');
  setOnline(true);
});
afterEach(() => {
  setVisibility('visible');
  setOnline(true);
});

describe('a stall is recognised by what came back, not by where it was raised', () => {
  it('counts deadlines, browser timeouts and code-less transport failures as stalls', () => {
    expect(isNetworkStall(stall())).toBe(true);
    expect(isNetworkStall(new DOMException('signal timed out', 'TimeoutError'))).toBe(true);
    expect(isNetworkStall(new TypeError('Failed to fetch'))).toBe(true);
    expect(isNetworkStall({ message: 'TypeError: Load failed', code: '' })).toBe(true);
  });
  it('never counts an answer the server gave as a stall', () => {
    expect(isNetworkStall(refused())).toBe(false);
    expect(isNetworkStall({ code: 'PGRST116', message: 'no rows' })).toBe(false);
    expect(isNetworkStall(new Error('boom'))).toBe(false);
    expect(isNetworkStall(null)).toBe(false);
  });
});

describe('one report per outage, backoff while it lasts', () => {
  it('files the first stall once, with the streak, and stays quiet for the rest of the outage', () => {
    const o = backgroundReadOutage('Surface.read', { baseMs: 30_000, capMs: 120_000 });
    let now = 1_000_000;
    for (let i = 0; i < 10; i += 1) {
      o.fail(stall(), undefined, now);
      now += 42_000;
    }
    expect(reportError).toHaveBeenCalledTimes(1);
    expect(reportError.mock.calls[0][1]).toBe('Surface.read');
    expect(reportError.mock.calls[0][2]).toEqual({ stalls: 1 });
  });

  it('a successful read ends the backoff at once, but a flapping network is one report per ceiling', () => {
    const o = backgroundReadOutage('Surface.read', { baseMs: 30_000, capMs: 120_000 });
    o.fail(stall(), undefined, 0);
    o.fail(stall(), undefined, 30_000);
    o.succeed();
    expect(o.stalls()).toBe(0);
    expect(o.ready(30_001)).toBe(true);
    // Production 2026-12-10 04:15-04:40 Chicago: stall, answer, stall ... every
    // 2 to 3 minutes for 25 minutes filed a row per flap. Now: one.
    for (let t = 60_000; t < BACKGROUND_READ_REPORT_CEILING_MS; t += 150_000) {
      o.fail(stall(), undefined, t);
      o.succeed();
    }
    expect(reportError).toHaveBeenCalledTimes(1);
    o.fail(stall(), undefined, BACKGROUND_READ_REPORT_CEILING_MS);
    expect(reportError).toHaveBeenCalledTimes(2);
  });

  it('an outage that outlives the ceiling is reported again', () => {
    const o = backgroundReadOutage('Surface.read', { baseMs: 30_000, capMs: 120_000 });
    o.fail(stall(), undefined, 0);
    o.fail(stall(), undefined, BACKGROUND_READ_REPORT_CEILING_MS - 1);
    o.fail(stall(), undefined, BACKGROUND_READ_REPORT_CEILING_MS);
    expect(reportError).toHaveBeenCalledTimes(2);
  });

  it('keeps the next ordinary poll after one stall, then backs off base, 2x, 4x to the cap; wake() lifts the gate', () => {
    const o = backgroundReadOutage('Surface.read', { baseMs: 30_000, capMs: 120_000 });
    expect(o.ready(0)).toBe(true);
    o.fail(stall(), undefined, 0);
    expect(o.delayMs()).toBe(0);
    expect(o.ready(0)).toBe(true);
    o.fail(stall(), undefined, 30_000);
    expect(o.delayMs()).toBe(30_000);
    expect(o.ready(59_999)).toBe(false);
    expect(o.ready(60_000)).toBe(true);
    o.fail(stall(), undefined, 60_000);
    expect(o.delayMs()).toBe(60_000);
    o.fail(stall(), undefined, 120_000);
    expect(o.delayMs()).toBe(120_000);
    o.fail(stall(), undefined, 240_000);
    expect(o.delayMs()).toBe(120_000);
    expect(o.ready(241_000)).toBe(false);
    o.wake();
    expect(o.ready(241_000)).toBe(true);
  });

  it('a server refusal is reported every time and never opens a backoff', () => {
    const o = backgroundReadOutage('Surface.read', { baseMs: 30_000, capMs: 120_000 });
    o.fail(refused(), undefined, 0);
    o.fail(refused(), undefined, 1);
    o.fail(refused(), { code: 'X' }, 2);
    expect(reportError).toHaveBeenCalledTimes(3);
    expect(reportError.mock.calls[2][2]).toEqual({ code: 'X' });
    expect(o.stalls()).toBe(0);
    expect(o.ready(3)).toBe(true);
  });

  it('files nothing while the page is hidden or the browser is offline', () => {
    const o = backgroundReadOutage('Surface.read', { baseMs: 30_000, capMs: 120_000 });
    setVisibility('hidden');
    o.fail(stall(), undefined, 0);
    o.succeed();
    setVisibility('visible');
    setOnline(false);
    o.fail(stall(), undefined, 1);
    expect(reportError).not.toHaveBeenCalled();
  });

  it('is one tracker per surface, shared by every mount', () => {
    const a = backgroundReadOutage('Surface.read', { baseMs: 1, capMs: 1 });
    const b = backgroundReadOutage('Surface.read', { baseMs: 5, capMs: 5 });
    expect(a).toBe(b);
  });
});

describe('the four surfaces that flooded route their background failures through it', () => {
  const read = (p: string) => readFileSync(resolve(__dirname, '..', p), 'utf8');
  const surfaces: Array<[string, string[]]> = [
    [
      'src/components/tournament/TournamentStartingTicker.tsx',
      ['TournamentStartingTicker.fetchFeed', 'TournamentStartingTicker.loadManagedSettings'],
    ],
    [
      'src/components/lobby/game-cards/useTournamentCardText.ts',
      ['TournamentCard.satelliteDestination'],
    ],
    ['src/pages/tournament/TournamentDetails.tsx', ['TournamentDetails.Failed_to_load_tournament']],
  ];
  for (const [file, contexts] of surfaces) {
    it(`${file} files ${contexts.join(', ')} only through backgroundReadOutage`, () => {
      const src = read(file);
      for (const context of contexts) {
        expect(src).toContain(`backgroundReadOutage('${context}'`);
        expect(src).not.toMatch(new RegExp(`reportError\\([^)]*'${context.replace('.', '\\.')}'`));
      }
    });
  }

  it('the ticker polls are gated by the backoff and woken by the tab and by `online`', () => {
    const src = read('src/components/tournament/TournamentStartingTicker.tsx');
    expect(src).toContain('if (!settingsOutage.ready()) return;');
    expect(src).toContain('if (!feedOutage.ready()) return;');
    expect(src).toContain('settingsOutage.wake();');
    expect(src).toContain('feedOutage.wake();');
    expect(src.match(/addEventListener\('online'/g)?.length).toBe(2);
  });

  it('a stalled satellite read keeps loading and retries instead of reading Unavailable', () => {
    const src = read('src/components/lobby/game-cards/useTournamentCardText.ts');
    expect(src).toMatch(/if \(isNetworkStall\(error\)\) \{\s*retry = setTimeout/);
  });
});
