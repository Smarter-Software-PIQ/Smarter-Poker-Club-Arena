import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';

/**
 * THE OWNER ALERT ROUTE KEEPS HIS CLUBS ONLY RULES (owner, Dan, 2026-12-30: "do
 * not give me random notification's from random clubs I am not a part of").
 *
 * Registry: docs/laws.d/the-owner-alert-route-keeps-his-clubs-only-rules.md
 *
 * The behaviour tests replay the migrations that installed each rule, so a later
 * migration that replaces the whole function could leave a rule out and they
 * would still pass. Every whole replacement carries every rule.
 *
 * Checked in every file, not the newest by number: a file with a lower number can
 * be merged, and installed, after one with a higher number.
 */
const DIR = resolve(__dirname, '..', 'supabase/migrations');
const WHOLE = 'CREATE OR REPLACE FUNCTION public.fn_ca_a_real_alert_reaches_the_owner()';

/** Whole replacements installed before all of the rules existed. Never add to this list. */
const INSTALLED_BEFORE = '20261231073213';

const RULES: Record<string, RegExp> = {
  'a game alert about nobody of his stops':
    /IF v_kind IN \('dealing', 'stage_held'\)[\s\S]{0,900}?IF v_subject \? 'outside_owners_clubs' THEN\s+RETURN NULL;/,
  'a frozen tournament outside his clubs stops': /A_FROZEN_TOURNAMENT_IS_IN_HIS_OWN_CLUBS_20261230/,
  'a blocked settlement outside his clubs stops':
    /IF v_kind = 'settlement_blocked' THEN[\s\S]{0,900}?IF v_subject \? 'outside_owners_clubs' THEN\s+RETURN NULL;/,
  'a slow hand alert names only his tables':
    /IF v_kind = 'hand_delay' AND v_subject \? 'outside_owners_clubs' THEN[\s\S]{0,300}?v_table_id := NULL;\s+v_tournament_id := NULL;/,
};

/** The rules a migration's whole replacement of the route leaves out. */
const missing = (sql: string): string[] => {
  const at = sql.lastIndexOf(WHOLE);
  if (at < 0) return [];
  const tag = /\bAS\s+(\$\w*\$)/.exec(sql.slice(at))!;
  const from = at + tag.index + tag[0].length;
  const body = sql.slice(from, sql.indexOf(tag[1], from));
  return Object.keys(RULES).filter((rule) => !RULES[rule].test(body));
};

it('every migration that replaces the whole route carries every rule', () => {
  const lost = readdirSync(DIR)
    .filter((f) => f.endsWith('.sql') && f.slice(0, 14) > INSTALLED_BEFORE)
    .flatMap((f) => missing(readFileSync(resolve(DIR, f), 'utf8')).map((rule) => `${f}: ${rule}`));
  expect(
    lost,
    'This replacement of fn_ca_a_real_alert_reaches_the_owner() drops a rule that is live. Start from the ' +
      'installed body (pg_get_functiondef), not from an older file. The slow hand block is in *_a_slow_hand_alert_names_only_his_own_tables.sql'
  ).toEqual([]);
});

it('notices each rule on its own, and passes a body that has them all', () => {
  const parts = [
    `IF v_kind IN ('dealing', 'stage_held') THEN x; IF v_subject ? 'outside_owners_clubs' THEN RETURN NULL; END IF; END IF;`,
    `-- A_FROZEN_TOURNAMENT_IS_IN_HIS_OWN_CLUBS_20261230`,
    `IF v_kind = 'settlement_blocked' THEN y; IF v_subject ? 'outside_owners_clubs' THEN RETURN NULL; END IF; END IF;`,
    `IF v_kind = 'hand_delay' AND v_subject ? 'outside_owners_clubs' THEN v_table_id := NULL; v_tournament_id := NULL; END IF;`,
  ];
  const file = (kept: string[]) =>
    `${WHOLE} RETURNS trigger AS $function$\n${kept.join('\n')}\n$function$;`;
  expect(missing(file(parts))).toEqual([]);
  Object.keys(RULES).forEach((rule, i) =>
    expect(missing(file(parts.filter((_, n) => n !== i))), rule).toEqual([rule])
  );
});
