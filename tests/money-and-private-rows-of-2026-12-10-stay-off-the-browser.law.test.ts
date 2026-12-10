/**
 * ===========================================================================
 *  LAW: MONEY AND PRIVATE ROWS OF 2026-12-10 STAY OFF THE BROWSER ROLES
 * ===========================================================================
 *
 * WHAT HAPPENED. Lane CA-E re-ran the security advisor checks against
 * production's catalog on 2026-12-10 after the 2026-12-08/10 review lanes and
 * confirmed:
 *
 *   - public.spin_bonus_pools, every Spin owner's live reserve balance, was
 *     readable by the public API key ("Anon read access" USING (true) with
 *     SELECT for anon and authenticated), although Club Arena's own source
 *     calls it a money table with no client-readable policy. The open policy
 *     was load-bearing only for the security_invoker view
 *     v_spin_tier_availability (the lobby's one 100x boolean per club);
 *   - union_announcements, daily_spins, table_activity and flash_pool_players
 *     carried account ids behind USING (true) with browser grants and no
 *     browser reader anywhere;
 *   - fn_check_anti_farming_gift_cap, fn_player_rakeback_rate and
 *     get_unique_players_24h answered about any account or club a signed-in
 *     caller named, though only definer functions, two triggers on tables no
 *     browser writes, and a service-role World Hub route call them.
 *
 * THE FIX, which this pins:
 *   20261210154224  the lobby boolean is answered by an owner function the
 *                   view selects from; every browser grant on the five tables
 *                   and the three functions is withdrawn; the four cold open
 *                   policies are dropped (ordinary install)
 *   20261210154229  the spin pool's open policy is dropped (daily window,
 *                   because every Spin settlement writes that table)
 *
 * HOW IT IS PINNED. The closing statements must be present, and NO LATER
 * migration may grant a browser role a privilege on one of the five tables or
 * EXECUTE on one of the three functions, recreate an open policy on them, or
 * point the lobby view back at the table. Behaviour is proved on a real
 * PostgreSQL by tests/sql/browser-roles-2026-12-10/run.sh (17 cases, before
 * and after, and after a second install).
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const DIR = resolve(process.cwd(), 'supabase/migrations');
const GRANTS = '20261210154224_money_and_private_rows_leave_the_browser_roles.sql';
const WINDOW = '20261210154229_spin_pool_open_read_policy_is_dropped.sql';

const read = (f: string) => readFileSync(resolve(DIR, f), 'utf8');
/** Line comments out: the rules live in statements. */
const code = (sql: string) => sql.replace(/--[^\n]*/g, (m) => ' '.repeat(m.length));
const squash = (s: string) => s.replace(/\s+/g, ' ');

const ALL = readdirSync(DIR)
  .filter((f) => /^\d{14}_.*\.sql$/.test(f))
  .sort();
const laterThan = (f: string) => ALL.filter((x) => x > f);

const TABLES = [
  'spin_bonus_pools',
  'union_announcements',
  'daily_spins',
  'table_activity',
  'flash_pool_players',
];
const FUNCTIONS = [
  'fn_check_anti_farming_gift_cap',
  'fn_player_rakeback_rate',
  'get_unique_players_24h',
];

describe('money and private rows of 2026-12-10 stay off the browser roles', () => {
  const G = squash(code(read(GRANTS)));
  const W = squash(code(read(WINDOW)));

  it('each file is one transaction with a lock timeout, and only the spin pool file waits for the window', () => {
    for (const [name, sql] of [
      [GRANTS, G],
      [WINDOW, W],
    ] as const) {
      expect(sql.match(/\bBEGIN;/g), name).toHaveLength(1);
      expect(sql.match(/\bCOMMIT;/g), name).toHaveLength(1);
      expect(sql, name).toMatch(/SET LOCAL lock_timeout = '\d+s'/);
    }
    expect(read(GRANTS)).not.toMatch(/^-- @install-window:/m);
    expect(read(WINDOW)).toMatch(/^-- @install-window: daily-maintenance$/m);
    expect(read(WINDOW)).toMatch(/^-- @locks: public\.spin_bonus_pools$/m);
  });

  it('the lobby boolean is answered by an owner function, not by the caller reading the table', () => {
    expect(G).toMatch(
      /CREATE OR REPLACE FUNCTION public\.fn_spin_tier_availability\(\) RETURNS TABLE\(club_id uuid, can_draw_100x boolean\) LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'public'/
    );
    expect(G).toMatch(/fn_spin_reserve_owner\(c\.id\) WHERE \(SELECT auth\.uid\(\)\) IS NOT NULL;/);
    expect(G).toContain(
      'REVOKE ALL ON FUNCTION public.fn_spin_tier_availability() FROM PUBLIC, anon, authenticated;'
    );
    expect(G).toContain(
      'GRANT EXECUTE ON FUNCTION public.fn_spin_tier_availability() TO authenticated, service_role;'
    );
    expect(G).toMatch(
      /CREATE OR REPLACE VIEW public\.v_spin_tier_availability WITH \(security_invoker = true\) AS SELECT a\.club_id, a\.can_draw_100x FROM public\.fn_spin_tier_availability\(\) a;/
    );
    // The view's pre-image is pinned, and the post-image is declared.
    expect(G).toContain("'de10d909a6ba3402ffbd7628b1d48b30'");
    expect(read(GRANTS)).toMatch(
      /^-- @live-proof: md5\(pg_get_functiondef\('public\.fn_spin_tier_availability\(\)'::regprocedure\)\) = '14e66ca76ab442d0cd0fe08dd8817150'/m
    );
  });

  it('every browser privilege on the five tables and the three functions is withdrawn, with PUBLIC named', () => {
    for (const t of TABLES) {
      expect(G).toContain(`REVOKE ALL ON public.${t} FROM PUBLIC, anon, authenticated;`);
    }
    for (const f of FUNCTIONS) {
      expect(G).toMatch(
        new RegExp(
          `REVOKE ALL ON FUNCTION public\\.${f}\\([^)]*\\) FROM PUBLIC, anon, authenticated;`
        )
      );
      expect(G).toMatch(
        new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${f}\\([^)]*\\) TO service_role;`)
      );
    }
    expect(G).toMatch(
      /RAISE EXCEPTION 'MONEY_ROWS_POSTCONDITION: a browser role still holds a table privilege/
    );
    expect(G).toMatch(
      /RAISE EXCEPTION 'MONEY_ROWS_POSTCONDITION: a browser role can still execute/
    );
  });

  it('the open policies are dropped, the spin pool one only after the grants are gone', () => {
    for (const [table, policy] of [
      ['union_announcements', 'union_announcements_select'],
      ['daily_spins', 'daily_spins_public_select'],
      ['table_activity', 'allow_read_table_activity'],
      ['flash_pool_players', 'flash_pool_players_read'],
    ]) {
      expect(G).toContain(`DROP POLICY IF EXISTS ${policy} ON public.${table};`);
    }
    expect(W).toContain('DROP POLICY IF EXISTS "Anon read access" ON public.spin_bonus_pools;');
    expect(W).toMatch(/SPIN_POOL_POLICY_PRECONDITION: 20261210154224 is not installed/);
  });

  it('no later migration hands a browser role these tables or functions again', () => {
    const tables = TABLES.join('|');
    const fns = FUNCTIONS.join('|');
    const regrantTable = new RegExp(
      `GRANT\\s+[^;]*\\bON\\s+(?:TABLE\\s+)?(?:public\\.)?(?:${tables})\\b[^;]*\\bTO\\b[^;]*\\b(anon|authenticated|PUBLIC)\\b`,
      'i'
    );
    const regrantFn = new RegExp(
      `GRANT\\s+(?:EXECUTE|ALL)[^;]*\\bFUNCTION\\b[^;]*\\b(?:public\\.)?(?:${fns})\\s*\\([^;]*\\bTO\\b[^;]*\\b(anon|authenticated|PUBLIC)\\b`,
      'i'
    );
    const openPolicy = new RegExp(
      `CREATE\\s+POLICY\\s+[^;]*\\bON\\s+(?:public\\.)?(?:${tables})\\b(?![^;]*\\bTO\\s+service_role\\b)[^;]*\\bUSING\\s*\\(\\s*true\\s*\\)`,
      'i'
    );
    const viewOnTable =
      /CREATE\s+(?:OR\s+REPLACE\s+)?VIEW\s+(?:public\.)?v_spin_tier_availability\b[^;]*\bspin_bonus_pools\b/i;
    const offenders: string[] = [];
    for (const f of laterThan(GRANTS).filter((x) => x !== WINDOW)) {
      const sql = code(read(f));
      if (regrantTable.test(sql)) offenders.push(`${f}: grants a closed table to a browser role`);
      if (regrantFn.test(sql)) offenders.push(`${f}: grants a closed function to a browser role`);
      if (openPolicy.test(sql)) offenders.push(`${f}: recreates an open policy on a closed table`);
      if (viewOnTable.test(sql))
        offenders.push(`${f}: points the lobby view back at spin_bonus_pools`);
    }
    expect(offenders).toEqual([]);
  });

  it('the native proof exists and runs both files in order', () => {
    const run = readFileSync(
      resolve(process.cwd(), 'tests/sql/browser-roles-2026-12-10/run.sh'),
      'utf8'
    );
    expect(run).toContain(GRANTS);
    expect(run).toContain(WINDOW);
  });
});
