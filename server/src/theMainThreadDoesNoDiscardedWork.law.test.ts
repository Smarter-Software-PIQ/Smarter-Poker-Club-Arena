/**
 * LAW: THE MAIN THREAD DOES NO WORK IT THROWS AWAY (2026-12-22).
 *
 * One thread deals every hand. At the nightly peak (about 900 hands in five
 * minutes) it ran at 95% of its core and a typical tournament hand started more
 * than a second late. A production CPU profile named three pieces of work whose
 * result nobody used. Each is pinned by behaviour, not by timing.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import * as optionSwitch from './engine/HorseOptionSwitch.js';
import {
  omahaMathCoreAdmissionGate,
  omahaStrategyInPlo6GateCandidates,
} from './engine/horseDecision/responseValidation.js';
import { Histogram, MetricsRegistry, percentile } from './observability/Metrics.js';
import { LightningPresence, type PresenceTableReport } from './lightning/LightningPresence.js';

describe('a metrics scrape', () => {
  it('never sorts the retained samples, and prints the same text', () => {
    const registry = new MetricsRegistry();
    const h = registry.histogram('x_ms', 'help', [1, 10, 100]);
    for (const v of [5, 0.5, 50, 500]) h.observe(v, { mode: 'mtt' });
    const sort = vi.spyOn(Array.prototype, 'sort');
    const text = registry.renderPrometheus();
    const sortedNumbers = sort.mock.contexts.filter(
      (a) => (a as unknown[]).length > 0 && typeof (a as unknown[])[0] === 'number'
    );
    sort.mockRestore();
    expect(sortedNumbers).toEqual([]);
    expect(text).toBe(
      [
        '# HELP x_ms help',
        '# TYPE x_ms histogram',
        'x_ms_bucket{le="1",mode="mtt"} 1',
        'x_ms_bucket{le="10",mode="mtt"} 2',
        'x_ms_bucket{le="100",mode="mtt"} 3',
        'x_ms_bucket{le="+Inf",mode="mtt"} 4',
        'x_ms_sum{mode="mtt"} 555.5',
        'x_ms_count{mode="mtt"} 4',
        '',
      ].join('\n')
    );
  });

  it('a snapshot still answers the exact percentiles', () => {
    const h = new Histogram('y_ms');
    const values = Array.from({ length: 101 }, (_, i) => (i * 37) % 101);
    for (const v of values) h.observe(v);
    const [s] = h.snapshot();
    expect([s.p50, s.p90, s.p95, s.p99]).toEqual(
      [0.5, 0.9, 0.95, 0.99].map((q) => percentile(values, q))
    );
  });
});

describe('one delivered option-switch configuration', () => {
  const name = 'omahaStrategyInPlo6';
  const config = (state: string) => ({
    version: 2,
    style: { version: 1, options: {} },
    options: { [name]: state },
  });

  it('is read once however many gates and answers ask, and a new delivery is read again', () => {
    let reads = 0;
    const delivered = new Proxy(config('off'), {
      get: (target, key) => {
        if (key === 'options') reads += 1;
        return Reflect.get(target, key);
      },
    });
    for (let answer = 0; answer < 5; answer++) {
      expect(omahaStrategyInPlo6GateCandidates({ [name]: true }, delivered)).toEqual([false, true]);
      omahaMathCoreAdmissionGate({}, delivered);
    }
    expect(reads).toBe(1);
    expect(omahaStrategyInPlo6GateCandidates({ [name]: true }, config('on'))[0]).toBe(
      optionSwitch.optionSwitchDecisionOpts({ [name]: 'on' })[name] ?? true
    );
  });

  it('nothing delivered, or an unreadable one, still leaves the request alone', () => {
    for (const bad of [null, undefined, 'x', 7, [], {}, { version: 9 }]) {
      expect(omahaStrategyInPlo6GateCandidates({ [name]: true }, bad)).toEqual([true]);
      expect(omahaStrategyInPlo6GateCandidates({ [name]: true }, bad)).toEqual([true]);
    }
  });
});

describe('Lightning presence', () => {
  it('asks no tournament table for a report', () => {
    const source = readFileSync(new URL('./GameServer.ts', import.meta.url), 'utf8');
    const body = source.split('private *lightningAnchorPresenceReports()')[1]!.split('\n  }\n')[0]!;
    expect(body.indexOf('engine.isTournament()')).toBeGreaterThan(-1);
    expect(body.indexOf('engine.isTournament()')).toBeLessThan(
      body.indexOf('engine.lightningPresenceReport()')
    );
  });

  it('who is dealt never depended on one: only unread device classes do', () => {
    const cash: PresenceTableReport[] = [
      {
        tableId: 'anchor',
        clusterId: 'c',
        players: [
          { userId: 'horse', presence: 'connected', inputDevice: true, platform: 'desktop' },
          { userId: 'person', presence: 'connected', inputDevice: false },
          { userId: 'gone', presence: 'disconnected', inputDevice: true },
        ],
      },
      {
        tableId: 'room',
        clusterId: 'c',
        players: [{ userId: 'person', presence: 'connected', platform: 'mobile' }],
      },
    ];
    const tournament: PresenceTableReport = {
      tableId: 'mtt',
      clusterId: null,
      players: ['horse', 'person', 'gone', 'named', 'elsewhere'].map((userId) => ({
        userId,
        presence: 'connected' as const,
        inputDevice: true,
        platform: 'desktop' as const,
      })),
    };
    const without = new LightningPresence(() => cash).snapshot('c', ['named']);
    const withIt = new LightningPresence(() => [...cash, tournament]).snapshot('c', ['named']);
    expect({ ...withIt, platforms: null }).toEqual({ ...without, platforms: null });
    // The limit of every player who can be dealt is the same with and without it.
    for (const userId of without.connected)
      expect(withIt.platforms[userId]).toBe(without.platforms[userId]);
  });
});
