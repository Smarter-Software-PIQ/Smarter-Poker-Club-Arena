/**
 * ===========================================================================
 *  LAW: A FROZEN ENGINE MINUTE IS NOT A STALLED BUST (2026-12-28)
 * ===========================================================================
 *
 * WHAT HAPPENED (2026-12-27 and 2026-12-28).
 *
 * Every 3-hour engine maintenance freeze (13:03Z, 16:03Z, 19:03Z, 22:03Z,
 * 01:03Z), players who busted right before the freeze (~:58Z) remained in
 * tournament_knockout_candidates (state = 'pending') while the engine was
 * frozen, crossing fn_ca_bust_backlog_page(4)'s raw wall-clock threshold at
 * :03:00Z even though live engine time was only 1.2-2.0 minutes, and then
 * resolved immediately after thaw at :05Z.
 *
 * THE FIX. 20261228023000 updates public.fn_ca_bust_backlog_stalled(integer)
 * to require fn_ca_engine_live_minutes(l.created_at, now()) >= p_minutes (with
 * a 3x / 30-minute wall-clock safety cap), matching fn_ca_tournament_dark_candidates.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ROOT = resolve(__dirname, '..');
const MIGRATIONS_DIR = join(ROOT, 'supabase/migrations');
const MIGRATION = '20261228023000_bust_backlog_uses_live_engine_minutes.sql';
const sql = readFileSync(join(MIGRATIONS_DIR, MIGRATION), 'utf8');

const stripComments = (s: string) => s.replace(/--[^\n]*/g, (m) => ' '.repeat(m.length));
const squash = (s: string) => s.replace(/\s+/g, ' ');
const functionBodies = (s: string, name: string): string[] => {
  const out: string[] = [];
  const re = new RegExp(
    `CREATE\\s+(?:OR\\s+REPLACE\\s+)?FUNCTION\\s+(?:public\\.)?${name}\\s*\\(`,
    'gi'
  );
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) {
    const tag = /AS\s+(\$[A-Za-z_]*\$)/i.exec(s.slice(m.index));
    if (!tag) continue;
    const start = m.index + tag.index + tag[0].length;
    const end = s.indexOf(tag[1], start);
    out.push(s.slice(m.index, end < 0 ? s.length : end));
  }
  return out;
};
const laterMigrations = () =>
  readdirSync(MIGRATIONS_DIR)
    .filter((f) => /^\d{14}_.*\.sql$/.test(f) && f > MIGRATION)
    .sort();

describe('LAW: a frozen engine minute is not a stalled bust', () => {
  it('is a single-transaction, short-budget, pinned, probed migration', () => {
    expect(MIGRATION.length).toBeLessThanOrEqual(60);
    expect(sql.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(sql.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(sql).toMatch(/SET LOCAL lock_timeout = '2s';/);
    expect(sql).toMatch(/SET LOCAL statement_timeout = '8s';/);
    expect(sql).toMatch(
      /^-- @replaces-md5: public\.fn_ca_bust_backlog_stalled\(integer\)=744b6a478c3c185f6da6edeb795df2c7$/m
    );
    expect(sql).toMatch(/^-- @probe-for: public\.fn_ca_bust_backlog_stalled$/m);
    expect(sql).toMatch(/^-- @live-proof: .+/m);
    expect(sql).toContain(
      "('public.fn_ca_bust_backlog_stalled(integer)', '86ff21ab4d6fc66f36811b20c027e9c2')"
    );
    expect(sql).toContain('p.proacl IS NOT DISTINCT FROM v_acl');
  });

  it('checks fn_ca_engine_live_minutes with a 3x / 30-minute wall-clock safety cap', () => {
    expect(sql).toContain('A_FROZEN_ENGINE_MINUTE_IS_NOT_A_STALLED_BUST_20261228');
    expect(sql).toContain(
      'public.fn_ca_engine_live_minutes(l.created_at, now()) >= GREATEST(p_minutes, 1)'
    );
    expect(sql).toContain(
      "GREATEST(make_interval(mins => 3 * GREATEST(p_minutes, 1)), interval '30 minutes')"
    );
  });

  it('every later whole-body redefinition of fn_ca_bust_backlog_stalled keeps fn_ca_engine_live_minutes', () => {
    for (const file of laterMigrations()) {
      const content = stripComments(readFileSync(join(MIGRATIONS_DIR, file), 'utf8'));
      for (const body of functionBodies(content, 'fn_ca_bust_backlog_stalled')) {
        expect(squash(body), file).toContain('fn_ca_engine_live_minutes');
      }
    }
  });
});
