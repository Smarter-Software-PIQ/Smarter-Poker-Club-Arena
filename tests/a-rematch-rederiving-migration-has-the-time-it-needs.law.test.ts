import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * A migration that re-derives the heads-up rematch copies, or reads the
 * settlement lane doctrine, gives itself the time that work takes.
 *
 * 2026-12-23: the registration door (20261217173915) gained
 * smarter_private.heads_up_rematch_rederive() and a doctrine check but kept the
 * 5 s statement budget sized for its own six replacements. The doctrine alone
 * took 1.2 s on production and over 5 s on the rehearsal copy, so the door was
 * refused with "canceling statement due to statement timeout". The migrations
 * that introduced the re-derive and the doctrine check used 60 s and 30 s.
 *
 * Registry: docs/laws.d/tests-a-rematch-rederiving-migration-has-the-time-it-needs.md
 */
const dir = resolve(__dirname, '..', 'supabase/migrations');
const files = readdirSync(dir).filter((f) => /^\d{14}_.+\.sql$/.test(f)).sort();
const seconds = (sql: string): number | null => {
  const m = sql.match(/SET LOCAL statement_timeout\s*=\s*'(\d+)(ms|s)'/);
  if (!m) return null;
  return m[2] === 'ms' ? Number(m[1]) / 1000 : Number(m[1]);
};

describe('a rematch re-deriving migration has the time it needs', () => {
  const heavy = files.filter((f) => {
    const sql = readFileSync(resolve(dir, f), 'utf8');
    return (
      /PERFORM smarter_private\.heads_up_rematch_rederive\(\)/.test(sql) ||
      /:=\s*public\.fn_ca_settlement_lane_doctrine\(\)/.test(sql)
    );
  });

  it('finds the re-deriving migrations, the registration door among them', () => {
    expect(heavy).toContain('20261217173915_multi_flight_registration_door_and_guarantee_waits_for_the_l.sql');
  });

  it('gives each one a statement budget of at least 30 s (the door: 60 s) and a short lock wait', () => {
    for (const f of heavy) {
      if (f < '20261217000000') continue; // earlier files installed under their own review
      const sql = readFileSync(resolve(dir, f), 'utf8');
      const budget = seconds(sql);
      expect(budget, f).not.toBeNull();
      expect(budget!, f).toBeGreaterThanOrEqual(30);
      expect(sql, f).toMatch(/SET LOCAL lock_timeout\s*=\s*'(\d|[12]\d{3}ms)s?'/);
    }
  });

  it('gives the registration door the re-derive its own 60 s', () => {
    const door = readFileSync(resolve(dir, '20261217173915_multi_flight_registration_door_and_guarantee_waits_for_the_l.sql'), 'utf8');
    expect(seconds(door)).toBe(60);
  });
});
