/**
 * LAW (2026-12-10): A TABLE BROUGHT BACK FROM AWAY IS NOT AN ERROR.
 *
 * "Table Display Fell Behind The Engine And Was Brought To The Present" was
 * reported 776 times for 147 players (2026-12-01 to 12-10), median wait 3.4 s
 * and a median of 2 skipped events: pages the browser had throttled while the
 * player was in another app or tab. That catch-up is the designed return. It
 * now happens in the same task as the return and is never reported; a page
 * that stayed in front and still fell behind is reported as before.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const reportError = vi.fn();
vi.mock('../src/utils/errorReporter', () => ({ reportError }));

import { EngineStateClient } from '../src/services/EngineStateClient';

type Inner = {
  inbox: unknown[];
  inboxArrivedAt: number[];
  lastPageAwayAt: number;
  lastSkipReportedAt: number;
  skipToPresent(): void;
};

function clientWithBacklog(headAgeMs: number): Inner {
  const c = new EngineStateClient({
    baseUrl: 'https://engine.example',
    tableId: 't1',
    getToken: async () => null,
    onSnapshot: () => undefined,
  } as never) as unknown as Inner;
  const now = Date.now();
  c.inbox = [
    { type: 'EVENT', seq: 1, payload: { type: 'chips_moved' } },
    { type: 'EVENT', seq: 2, payload: { type: 'player_action' } },
  ];
  c.inboxArrivedAt = [now - headAgeMs, now - headAgeMs + 10];
  return c;
}

const flush = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
};

/* The report loads two files on first use. A busy runner took longer over that
   than the few ticks `flush` waits, and the law failed two publishes in a row
   (2026-12-23). Loaded here, both answers are the code's and not the disk's. */
beforeAll(async () => {
  await import('../src/utils/errorReporter');
  await import('../src/lib/longFrameWatch');
});

afterEach(() => reportError.mockReset());

describe('LAW: a table brought back from away is not an error (behaviour)', () => {
  it('a backlog built while the page was away is caught up silently', async () => {
    const c = clientWithBacklog(5_000);
    c.lastPageAwayAt = Date.now() - 1_000;
    c.skipToPresent();
    await flush();
    expect(c.inbox).toHaveLength(0);
    expect(reportError).not.toHaveBeenCalled();
  });

  it('a page that stayed in front and fell behind is still reported', async () => {
    const c = clientWithBacklog(5_000);
    c.lastPageAwayAt = Date.now() - 60_000;
    c.skipToPresent();
    await vi.waitFor(() => expect(reportError).toHaveBeenCalled());
    await flush();
    expect(c.inbox).toHaveLength(0);
    expect(reportError).toHaveBeenCalledTimes(1);
    expect(reportError.mock.calls[0][1]).toBe('EngineStateClient.inbox_skipped_to_present');
  });
});

describe('LAW: a table brought back from away is not an error (wiring)', () => {
  const src = readFileSync(resolve(__dirname, '..', 'src/services/EngineStateClient.ts'), 'utf8');
  it('the visibility handler stamps away time both ways and drains on return', () => {
    expect(src).toMatch(
      /this\.onVisibility = \(\) => \{\s*\/\/[^\n]*\n\s*this\.lastPageAwayAt = Date\.now\(\);\s*if \(document\.visibilityState !== 'visible'\) return;[\s\S]{0,400}if \(this\.inbox\.length > 0\) this\.drainInbox\(\);/
    );
  });
  it('only a skip not explained by time away is reported', () => {
    expect(src).toMatch(/if \(skipped > 0 && !whileAway\) this\.noteSkippedToPresent/);
  });
});
