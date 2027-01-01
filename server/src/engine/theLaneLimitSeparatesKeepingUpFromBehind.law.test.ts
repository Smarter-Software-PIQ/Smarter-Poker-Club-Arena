/**
 * The limit of TournamentHorseTurnsWaitTooLong lies between a lane that keeps up
 * and one that is behind, and both of the thread's alerts stay with the agents.
 *
 * The real lane runs here on a simulated thread at December 31's volume: 30
 * tournament turns a second, 8 ms each, one at a time or ten at once. What
 * changes is the other work in each pass of the loop.
 *
 * Registry: docs/laws.d/server-src-engine-theLaneLimitSeparatesKeepingUpFromBehind.md
 */
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { TournamentHorseTurnLane } from './tournamentHorseTurnLane.js';

const root = resolve(__dirname, '../../..');
const rules = readFileSync(resolve(root, 'infra/monitoring/alert-rules.yml'), 'utf8');
const rule = (name: string) => {
  const from = rules.indexOf(`- alert: ${name}\n`);
  expect(from, name).toBeGreaterThan(-1);
  const to = rules.indexOf('\n      - alert: ', from + 1);
  return rules.slice(from, to === -1 ? undefined : to);
};

const TURN_MS = 8;
const TURNS_PER_SECOND = 30;

/** Average wait, in ms, of the turns that waited in five minutes. */
function averageWait(otherWorkMs: number, bunch: number): number {
  let now = 0;
  let pass: (() => void) | null = null;
  let waited = 0;
  let waitedMs = 0;
  const lane = new TournamentHorseTurnLane({ clock: () => now, nextPass: (run) => (pass = run) });
  const { signal } = new AbortController();
  for (let due = 0; now < 300_000; ) {
    now += otherWorkMs;
    for (; due <= now; due += (bunch * 1000) / TURNS_PER_SECOND) {
      for (let i = 0; i < bunch; i++) {
        const began = now;
        if (lane.hasRoomNow()) {
          const done = lane.startNow();
          now += TURN_MS;
          done();
        } else {
          lane.wait(signal, () => {
            waited += 1;
            waitedMs += now - began;
            now += TURN_MS;
          });
        }
      }
    }
    const run = pass as (() => void) | null;
    pass = null;
    run?.();
  }
  return waited === 0 ? 0 : waitedMs / waited;
}

describe('the limit on a waiting tournament turn', () => {
  const limit = Number(/> (\d+)\n\s*\)\n/.exec(rule('TournamentHorseTurnsWaitTooLong'))?.[1]);

  it('is above every average the lane gives while it keeps up', () => {
    for (const other of [2, 10, 20, 25])
      for (const bunch of [1, 10])
        expect(averageWait(other, bunch), `${other} ms, ${bunch} at once`).toBeLessThan(limit / 2);
  });

  it('is below every average the lane gives once it is behind', () => {
    for (const other of [30, 50, 90, 110])
      for (const bunch of [1, 10])
        expect(averageWait(other, bunch), `${other} ms, ${bunch} at once`).toBeGreaterThan(
          limit * 1.5
        );
  });

  it('leaves both alerts with the agents: a warning, and no name on the owner route', () => {
    const dir = resolve(root, 'supabase/migrations');
    const mapping = readdirSync(dir)
      .filter((file) => file.endsWith('.sql'))
      .map((file) => readFileSync(resolve(dir, file), 'utf8'))
      .filter((sql) => sql.includes('fn_ca_owner_page_kind('));
    expect(mapping.length).toBeGreaterThan(0);
    for (const name of ['EngineMainThreadFull', 'TournamentHorseTurnsWaitTooLong']) {
      expect(rule(name)).toMatch(/severity: warning\n/);
      expect(rule(name)).not.toMatch(/page: /);
      for (const sql of mapping) expect(sql.includes(name), name).toBe(false);
    }
  });
});
