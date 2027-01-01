import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { migrationNames } from './helpers/migrationCorpus';

/**
 * A CLUB NEVER NEEDS APPROVAL TO ADD A GAME (owner, 2026-12-30).
 *
 * "THEY CAN ADD ANY AND ALL TOURNAMENTS, CASH GAMES ETC WITHOUT REQUIRING
 * APPROVAL OR AUTHORIZATION OR ANYTHING ELSE." The doors that add a game ask
 * who is asking (the club's own owner, co-owner or admin) and whether the
 * settings are valid. Billing is recorded there and never refuses
 * (20261231044137). This keeps a later migration from adding an approval step
 * to one of them, or from dropping the rule out of the billing decision.
 */
const DIR = resolve(__dirname, '../supabase/migrations');
const RULE = '20261231044137_billing_never_stops_a_club_adding_games.sql';
const DOORS = [
  'fn_can_create_games',
  'fn_game_creation_access',
  'fn_create_tournament',
  'fn_create_tournament_request',
  'fn_create_tournament_governed_legacy',
  'fn_tournament_config_refusal',
  'fn_upsert_tournament_schedule',
  'fn_can_manage_tournament_schedule',
  'fn_cash_game_create',
  'fn_cash_game_create_impl_20260905',
  'fn_tournaments_creation_guard',
  'fn_tables_creation_guard',
];
/** The platform's own approval queue and its switch. */
const APPROVAL = /ca_operator_policy|ca_operator_approvals|fn_ca_operator_request_approval/;

/** Each `CREATE FUNCTION public.<name>` in the file, with its body. */
function definitions(sql: string, name: string): string[] {
  const re = new RegExp(
    String.raw`create\s+(?:or\s+replace\s+)?function\s+(?:public\.)?${name}\s*\([\s\S]*?\bas\s+(\$\w*\$)[\s\S]*?\1`,
    'gi'
  );
  return sql.match(re) ?? [];
}

const since = migrationNames().filter((file) => file >= RULE);

describe('adding a game to a club', () => {
  it('has the billing rule, and it is still in the newest billing decision', () => {
    const files = since.filter(
      (file) =>
        definitions(readFileSync(resolve(DIR, file), 'utf8'), 'fn_ca_commerce_admission_decide')
          .length > 0
    );
    expect(files).toContain(RULE);
    const newest = definitions(
      readFileSync(resolve(DIR, files.sort().at(-1)!), 'utf8'),
      'fn_ca_commerce_admission_decide'
    ).at(-1)!;
    expect(newest).toMatch(
      /p_scope_kind = 'club' AND p_action IN \('open_table', 'create_tournament'\)/
    );
  });

  it('the check recognises an approval step in a door', () => {
    const bad = `CREATE OR REPLACE FUNCTION public.fn_create_tournament(a uuid) RETURNS jsonb
      LANGUAGE plpgsql AS $function$ BEGIN RETURN public.fn_ca_operator_request_approval('x'); END $function$;`;
    expect(definitions(bad, 'fn_create_tournament')).toHaveLength(1);
    expect(definitions(bad, 'fn_create_tournament')[0]).toMatch(APPROVAL);
  });

  it('no migration since then gives a door an approval step', () => {
    const wrong: string[] = [];
    for (const file of since) {
      const sql = readFileSync(resolve(DIR, file), 'utf8');
      for (const door of DOORS)
        for (const body of definitions(sql, door))
          if (APPROVAL.test(body)) wrong.push(`${file}: ${door}`);
    }
    expect(wrong).toEqual([]);
  });
});
