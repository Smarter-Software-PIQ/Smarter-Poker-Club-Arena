/**
 * A BREAK RECORDS ITS OWN END AS IT ENDS (2026-12-28).
 *
 * The thaw deletes the break row; the engine writes the log a moment later. A
 * watch that ran between the two counted five frozen minutes as play and paged
 * critical after most engine cycles. The delete leaves the end behind in its
 * own transaction, and the live-minutes reader reads it.
 */
import { expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';

const dir = resolve(__dirname, '../supabase/migrations');
const since = readdirSync(dir)
  .filter((f) => f.endsWith('.sql') && f >= '20261228160807')
  .sort()
  .map((f) => readFileSync(resolve(dir, f), 'utf8'));

it('the delete leaves the end behind, and every later live-minutes body reads it', () => {
  expect(since[0]).toMatch(
    /AFTER DELETE ON public\.engine_maintenance_break\s+FOR EACH ROW WHEN \(OLD\.enforce_freeze\)/
  );
  const bodies = since.filter((sql) =>
    /FUNCTION public\.fn_ca_engine_live_minutes|functiondef\('public\.fn_ca_engine_live_minutes/.test(
      sql
    )
  );
  expect(bodies.length).toBeGreaterThan(0);
  for (const sql of bodies) expect(sql).toContain('smarter_private.engine_last_break');
  for (const sql of since) {
    expect(sql).not.toMatch(/DROP TRIGGER (IF EXISTS )?zz_break_leaves_its_end/);
  }
});
