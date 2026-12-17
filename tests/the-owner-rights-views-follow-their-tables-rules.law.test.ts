/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  THE OWNER-RIGHTS VIEWS FOLLOW THEIR TABLES' RULES (2026-12-17, binding)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Supabase's security advisor marks two views ERROR (security_definer_view):
 * public.tournament_players_public and public.hand_history_for_viewer. Both
 * read with their owner's rights on purpose, and other laws hold them there
 * (a-closed-persons-tournament-name-is-not-public,
 * anonymous-seats-sessions-and-stats-stay-closed): each masks something its
 * reader may not read raw (a closed person's name, another seat's real id in
 * an anonymous hand), and its table's own RESTRICTIVE policy hides exactly the
 * rows the view exists to show masked. A caller-rights view would empty them.
 *
 * What owner rights put at risk is that the view's own WHERE becomes the only
 * access rule its rows pass. On 2026-12-16 (wave 6C) tournament_players_public
 * stopped calling fn_ca_can_read_tournament_roster and inlined the club, union
 * and private-tournament rules for speed (423 ms to 9.3 ms). Measured live on
 * 2026-12-17 the copy matched the table's rule exactly (27 tournament scopes,
 * anon and six signed-in personas, 0 rows differ), but nothing tied the copy
 * to its source: a later change to the helpers would move the table's rule and
 * leave the view behind, silently.
 *
 * THE LAW:
 *   1. A migration that redefines any helper the roster rule is made of must
 *      redefine tournament_players_public in the same file.
 *   2. Every later definition of tournament_players_public keeps a reader to
 *      their own rows or to tournaments the roster rule admits: it still names
 *      the caller, the tournament, and the private-tournament check.
 *   3. Every later definition of hand_history_for_viewer admits only hands the
 *      caller was dealt into, the same test hand_history_authenticated_select
 *      applies.
 *   4. No later migration gives any other view owner rights.
 *
 * Registry: docs/laws.d/the-owner-rights-views-follow-their-tables-rules.md
 */
import { describe, expect, it } from 'vitest';
import { migrationFiles, readMigration } from './helpers/migrations';

const INLINED = '20261216114500_wave6c_diamond_spins_stats_roster_indexes_and_cron_sync.sql';
const SINCE = INLINED.slice(0, 14);
const OWNER_RIGHTS_VIEWS = new Set(['tournament_players_public', 'hand_history_for_viewer']);
const ROSTER_HELPERS = [
  'fn_ca_can_read_tournament_roster',
  'fn_poker_can_read_games',
  'fn_club_scope_ids',
  'fn_union_oversees_club',
];

/** Comments out, whitespace squashed, so a rule cannot hide in a note. */
const code = (sql: string) =>
  sql
    .replace(/--[^\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\s+/g, ' ');

const fromInlining = () => migrationFiles().filter((f) => f.slice(0, 14) >= SINCE);
const later = () => migrationFiles().filter((f) => f.slice(0, 14) > SINCE);

const redefinesView = (sql: string, view: string) =>
  new RegExp(`CREATE (?:OR REPLACE )?VIEW public\\.${view}\\b`, 'i').test(sql);

/** The body of the last CREATE VIEW for `view` in `sql`, up to its terminating semicolon. */
function viewBody(sql: string, view: string): string {
  const re = new RegExp(`CREATE (?:OR REPLACE )?VIEW public\\.${view}\\b`, 'gi');
  let start = -1;
  for (let m = re.exec(sql); m; m = re.exec(sql)) start = m.index;
  if (start < 0) return '';
  const end = sql.indexOf(';', start);
  return sql.slice(start, end < 0 ? undefined : end);
}

describe('the inlined roster rule cannot drift from its helpers', () => {
  it('the inlining migration is where the copy starts', () => {
    expect(redefinesView(code(readMigration(INLINED)), 'tournament_players_public')).toBe(true);
  });

  it.each(ROSTER_HELPERS)(
    'a later migration that redefines %s also redefines tournament_players_public',
    (helper) => {
      const fn = new RegExp(`CREATE (?:OR REPLACE )?FUNCTION (?:public\\.)?${helper}\\s*\\(`, 'i');
      for (const f of later()) {
        const sql = code(readMigration(f));
        if (!fn.test(sql)) continue;
        expect(
          redefinesView(sql, 'tournament_players_public'),
          `${f} changes ${helper}, which tournament_players_public copies inline ` +
            `(${INLINED}). Redefine the view in the same file so its rows keep ` +
            `the table's rule.`
        ).toBe(true);
      }
    }
  );
});

describe('every definition since the inlining still filters by the caller', () => {
  it('tournament_players_public: own rows, or a tournament the roster rule admits', () => {
    for (const f of fromInlining()) {
      const body = viewBody(code(readMigration(f)), 'tournament_players_public');
      if (!body) continue;
      expect(body, f).toMatch(/tp\.user_id = \(SELECT auth\.uid\(\)(?: AS uid)?\)/i);
      expect(body, f).toMatch(/JOIN public\.tournaments auth_t ON auth_t\.id = tp\.tournament_id/i);
      expect(body, f).toMatch(/auth_t\.club_id IS NULL AND auth_t\.union_id IS NULL/i);
      expect(body, f).toMatch(/COALESCE\(auth_t\.is_private, false\)/i);
      expect(body, f).toMatch(/lifecycle_status IS DISTINCT FROM 'retired'/i);
      expect(body, f).not.toMatch(/WHERE\s+true\b/i);
    }
  });

  it('hand_history_for_viewer: only hands the caller was dealt into', () => {
    for (const f of migrationFiles()) {
      const body = viewBody(code(readMigration(f)), 'hand_history_for_viewer');
      if (!body || f.slice(0, 14) < '20261208201041') continue;
      expect(body, f).toMatch(
        /WHERE auth\.uid\(\) IS NOT NULL AND (?:h\.)?players @> jsonb_build_array\(jsonb_build_object\('userId', \(SELECT auth\.uid\(\)\)::text\)\)/i
      );
    }
  });
});

describe('owner rights stay with these two views', () => {
  it('no later migration gives another view owner rights', () => {
    const owner =
      /(?:ALTER VIEW|CREATE (?:OR REPLACE )?VIEW) (?:public\.)?([a-z0-9_]+)\b[^;]*?security_invoker\s*=\s*(?:false|off|0)/gi;
    for (const f of later()) {
      const sql = code(readMigration(f));
      for (let m = owner.exec(sql); m; m = owner.exec(sql))
        expect(
          OWNER_RIGHTS_VIEWS.has(m[1].toLowerCase()),
          `${f} gives public.${m[1]} owner rights. A view in an exposed schema reads ` +
            `with its caller's rights unless a law names it here with its reason.`
        ).toBe(true);
    }
  });
});
