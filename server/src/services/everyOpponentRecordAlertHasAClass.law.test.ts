/**
 * LAW (2026-12-28, shared memory swarm): EVERY ALERT THE OPPONENT RECORD STORE CAN RAISE HAS ITS OWN CLASS IN
 * PRODUCTION ALERTS. A name with no row in smarter_private.reliability_alert_classes arrives unclassified. The alerts
 * OpponentRecordNotDelivered and OpponentRecordSectionsNotKept were first written without one: the older rows match
 * the prefix OpponentHud only.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { HUD_ALERT_NAMES } from './OpponentHudStore.js';

const dir = fileURLToPath(new URL('../../../supabase/migrations/', import.meta.url));
/** the alert name patterns of every rule row a migration writes: (priority, 'source', 'NAME', 'severity', 'class', ... */
function classifiedPatterns(sql: string): string[] {
  const code = sql.replace(/--[^\n]*/g, '');
  if (!/INSERT INTO\s+smarter_private\.reliability_alert_classes/i.test(code)) return [];
  return [
    ...code.matchAll(/\(\s*\d+\s*,\s*'[^']*'\s*,\s*'([^']+)'\s*,\s*'[^']*'\s*,\s*'[a-z_]+'/g),
  ].map((m) => m[1]!);
}
const matches = (pattern: string, name: string): boolean =>
  pattern.endsWith('%') ? name.startsWith(pattern.slice(0, -1)) : pattern === name;

describe('every alert of the opponent record store has a class', () => {
  const patterns = readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .flatMap((f) => classifiedPatterns(readFileSync(dir + f, 'utf8')))
    .filter((p) => p !== '%');
  it('the reader finds the rows of the older alerts (it is not passing on nothing)', () => {
    expect(patterns).toContain('OpponentHudDrift');
    expect(patterns).toContain('OpponentHudLoadFailing');
  });
  it('each name the store can raise is classified by name or by its family', () => {
    for (const name of HUD_ALERT_NAMES)
      expect(
        patterns.some((p) => matches(p, name)),
        name
      ).toBe(true);
  });
  it('a name nobody classified is found out', () => {
    expect(patterns.some((p) => matches(p, 'AnAlertNobodyClassified'))).toBe(false);
  });
});
