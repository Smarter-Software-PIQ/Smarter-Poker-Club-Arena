/**
 * A LIVE PUBLISHER IS READ WHEN IT HAS FINISHED (2026-12-25).
 *
 * The publisher installs the client and then proves it for up to three
 * minutes. Scoped Cashier UI Proof read that run in between and failed twice
 * on December 25, one and five seconds before the publisher succeeded.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  PUBLISHER_READS,
  PUBLISHER_WAIT_MS,
  finishedPublisherRun,
} from '../scripts/verification-harness/finished-publisher.mjs';

const reader = (...states: object[]) => {
  let n = 0;
  return { read: async () => states[Math.min(n++, states.length - 1)], count: () => n };
};
const quiet = { sleep: async () => undefined, log: () => undefined };

describe('a live publisher is read when it has finished', () => {
  it('waits for a run in progress and returns its real conclusion', async () => {
    const r = reader({ status: 'in_progress' }, { status: 'completed', conclusion: 'success' });
    expect(await finishedPublisherRun(r.read, quiet)).toEqual({
      status: 'completed',
      conclusion: 'success',
    });
    expect(r.count()).toBe(2);
  });

  it('returns a failed publisher at once: the caller refuses it, nothing retries it', async () => {
    const r = reader({ status: 'completed', conclusion: 'failure' });
    expect((await finishedPublisherRun(r.read, quiet)).conclusion).toBe('failure');
    expect(r.count()).toBe(1);
  });

  it('gives up after a bounded wait and hands back the unfinished run', async () => {
    const r = reader({ status: 'in_progress' });
    expect((await finishedPublisherRun(r.read, quiet)).status).toBe('in_progress');
    expect(r.count()).toBe(PUBLISHER_READS);
    expect(PUBLISHER_READS * PUBLISHER_WAIT_MS).toBeLessThanOrEqual(7 * 60_000);
  });

  it.each(['cashier-ui-proof.mjs', 'lobby-ui-proof.mjs'])(
    '%s waits, and still accepts only a finished success',
    (file) => {
      const src = readFileSync(resolve(__dirname, '../scripts/verification-harness', file), 'utf8');
      expect(src).toContain('await finishedPublisherRun(() => jsonResponse(api, headers))');
      expect(src).toContain("run.status !== 'completed' ||");
      expect(src).toContain("run.conclusion !== 'success'");
    }
  );
});
