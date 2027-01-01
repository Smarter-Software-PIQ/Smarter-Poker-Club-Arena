import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { newestFunctionText } from './helpers/newestFunctionText';
import { STALL_WATCH_FAMILIES } from '../server/src/observability/stallWatchExposition';

/**
 * LAW: THE STALL WATCH READS A SMALL PAGE (2026-12-31)
 *
 * Every ten seconds the database asks the engine which tables have stopped. It
 * downloaded all of /metrics (331 KB, built on the thread that deals every
 * hand) to read eleven families, and that was 0.65 s of its 0.67 s. It now
 * reads /metrics/stall-watch. Two things would quietly undo that:
 *   - the tick going back to /metrics for an ordinary reading;
 *   - a reader in the database parsing a family the page does not carry, which
 *     reads as "no such number", never as an error.
 *
 * Registry: docs/laws.d/tests-the-stall-watch-reads-a-small-page.md
 */
const families = (sql: string) => {
  const found = new Set<string>();
  // The readers anchor every sample on the newline before it.
  for (const m of sql.matchAll(/\\n(poker_[a-z0-9_]+)/g)) found.add(m[1]);
  return found;
};

describe('the stall watch reads a small page', () => {
  it('asks for /metrics only when the engine answers that it has no small page', () => {
    const tick = newestFunctionText('fn_ca_table_stall_watch_tick');
    const urls = [...tick.matchAll(/http_get\('([^']+)'\)/g)].map((m) => m[1]);
    expect(urls).toEqual([
      'https://engine.smarter.poker/metrics/stall-watch',
      'https://engine.smarter.poker/metrics',
    ]);
    expect(tick).toMatch(
      /metrics\/stall-watch'\) h;\s+--[^\n]*\n\s+IF v_status = 404 THEN\s+SELECT h\.status, h\.content INTO v_status, v_body FROM extensions\.http_get\('https:\/\/engine\.smarter\.poker\/metrics'\)/
    );
  });

  it('carries every family the two database readers parse, and no family nobody reads', () => {
    const read = new Set([
      ...families(newestFunctionText('fn_ca_table_stall_watch_ingest')),
      ...families(newestFunctionText('fn_ca_safety_net_counters_ingest')),
    ]);
    expect([...read].sort()).toEqual([...STALL_WATCH_FAMILIES].sort());
  });

  it('is written by the same lines as the full scrape', () => {
    const server = readFileSync(resolve(__dirname, '../server/src/GameServer.ts'), 'utf8');
    for (const writer of [
      '...this.maintenanceBreakActiveLines()',
      '...this.engineInfoLines()',
      '...this.fleetTablesStalledLines(',
      '...this.tableMsSinceProgressLines(',
      '...eventDbBulkheadPrometheusLines()',
      '...tournamentFreezeSignals.prometheusLines()',
    ])
      expect(server.split(writer).length - 1, writer).toBe(2);
  });
});
