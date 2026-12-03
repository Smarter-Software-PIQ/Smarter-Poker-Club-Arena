/**
 * LAW: AN ANONYMOUS TABLE'S HANDS ARE NAMED BY SEAT IN THE JACKPOT AND NEMESIS
 * READS, AND THE JACKPOT PAYOUTS STORE THE SEAT NAME (2026-12-03).
 *
 * At an anonymous table (`tables.is_anonymous`) every seat is `Player <seat>`
 * with no avatar, live and afterwards. Migration 20261203061556 closes the
 * SQL reads that resolved real names from user ids (fn_bbj_recent_hits,
 * fn_bbj_hand_detail, fn_poker_diamond_jackpot_hand_detail), leaves hands
 * dealt at an anonymous table out of Nemesis (ca_player_nemesis,
 * ca_player_nemesis_by_club), and makes the two jackpot payouts store the seat
 * name in bbj_winners.
 *
 * This file pins the structure:
 *   - each replaced read is the newest definition in the repository, carries
 *     the anonymous branch, and keeps its previous signature and attributes;
 *   - the payouts are changed by one anchored replacement each, whose needle
 *     occurs exactly once in the previous body, and applying it changes ONE
 *     line: the bbj_winners display-name values. The money statements are the
 *     previous body's, byte for byte;
 *   - nothing reads whether a seat is a horse (CLAUDE.md 10.5).
 *
 * The behaviour was run against a fixture on PostgreSQL 16 when the migration
 * was written (docs/changelog/2026-12-03-anonymous-tables-leak-nothing-live-or-after.md).
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..');
const DIR = join(ROOT, 'supabase/migrations');
const FILE = '20261203061556_anonymous_table_jackpot_and_nemesis_reads_name_the_seat.sql';
const SQL = readFileSync(join(DIR, FILE), 'utf8');

function definition(sql: string, name: string): string | null {
  const re = new RegExp(`CREATE (?:OR REPLACE )?FUNCTION public\\.${name}\\(`, 'g');
  let last: string | null = null;
  let m: RegExpExecArray | null;
  while ((m = re.exec(sql))) {
    const end = sql.indexOf('$function$;', m.index);
    if (end < 0) break;
    last = sql.slice(m.index, end + '$function$;'.length);
  }
  return last;
}

/** The newest definition of `name` in a migration BEFORE this one, by file order. */
function previous(name: string): { file: string; def: string } {
  const files = readdirSync(DIR)
    .filter((f) => f.endsWith('.sql') && f < FILE)
    .sort();
  let found: { file: string; def: string } | null = null;
  for (const f of files) {
    const text = readFileSync(join(DIR, f), 'utf8');
    if (!text.includes(`FUNCTION public.${name}(`)) continue;
    const def = definition(text, name);
    if (def) found = { file: f, def };
  }
  if (!found) throw new Error(`no previous definition of ${name}`);
  return found;
}

/** Everything before the body: signature, RETURNS, LANGUAGE, volatility, SECURITY, SET. */
const header = (def: string) =>
  def
    .slice(0, def.indexOf('$function$'))
    .replace(/^CREATE (OR REPLACE )?FUNCTION/, 'CREATE FUNCTION')
    .replace(/\s+/g, ' ')
    .trim();

const READS: Array<[string, string, RegExp]> = [
  [
    'fn_bbj_recent_hits',
    '20260911133927_the_winners_list_can_be_asked_for_one_jackpot_at_a_time.sql',
    /public\.fn_ca_hand_is_anonymous\(h\.players, p\.table_id\)/,
  ],
  [
    'fn_bbj_hand_detail',
    '20260911133435_the_mini_jackpot_is_seen_and_discoverable_like_the_main.sql',
    /public\.fn_ca_hand_is_anonymous\(\(SELECT players FROM hh\), \(SELECT table_id FROM pay\)\)/,
  ],
  [
    'fn_poker_diamond_jackpot_hand_detail',
    '20261012191143_diamond_cash_jackpots_settle_with_the_accepted_hand.sql',
    /public\.fn_ca_hand_is_anonymous\(\(SELECT players FROM hh\), \(SELECT table_id FROM pay\)\)/,
  ],
  [
    'ca_player_nemesis',
    '20261031161532_separate_cash_and_tournament_statistics_and_histories.sql',
    /anon_tables AS MATERIALIZED \(\s*SELECT anon_t\.id FROM public\.tables anon_t WHERE anon_t\.is_anonymous/,
  ],
  [
    'ca_player_nemesis_by_club',
    '20261119184500_reporting_functions_resolve_must_move_receipts.sql',
    /anon_tables AS MATERIALIZED \(SELECT anon_t\.id FROM public\.tables anon_t WHERE anon_t\.is_anonymous\)/,
  ],
];

describe('the replaced reads', () => {
  it.each(READS)(
    '%s replaces the newest definition and keeps its contract',
    (name, prevFile, branch) => {
      const mine = definition(SQL, name);
      expect(mine, `${name} is replaced in ${FILE}`).not.toBeNull();
      const prev = previous(name);
      expect(prev.file).toBe(prevFile);
      expect(header(mine!)).toBe(header(prev.def));
      expect(mine!).toMatch(branch);
      // Every later migration that defines it would undo this one.
      const later = readdirSync(DIR).filter(
        (f) =>
          f.endsWith('.sql') && f > FILE && definition(readFileSync(join(DIR, f), 'utf8'), name)
      );
      expect(
        later,
        `a later migration redefines ${name}; carry the anonymous branch into it`
      ).toEqual([]);
    }
  );

  it('names every player of an anonymous jackpot hand by seat and returns no avatar or player number', () => {
    const recent = definition(SQL, 'fn_bbj_recent_hits')!;
    expect(recent).toContain(
      'CASE WHEN x.ca_anon THEN public.fn_ca_anonymous_seat_name(x.ca_anon_players, x.winner_user_id::text)'
    );
    expect(recent).toContain(
      'CASE WHEN x.ca_anon THEN public.fn_ca_anonymous_seat_name(x.ca_anon_players, x.loser_user_id::text)'
    );
    expect(recent).toContain(
      'CASE WHEN x.ca_anon THEN public.fn_ca_anonymous_seat_name(x.ca_anon_players, r.user_id::text)'
    );
    expect(recent).toContain(
      "CASE WHEN x.ca_anon THEN NULL ELSE NULLIF(bb.arena_avatar_url, '') END"
    );
    expect(recent).toContain('CASE WHEN x.ca_anon THEN NULL ELSE bb.player_number::text END');
    for (const name of ['fn_bbj_hand_detail', 'fn_poker_diamond_jackpot_hand_detail']) {
      const d = definition(SQL, name)!;
      expect(d).toContain(
        "CASE WHEN (SELECT v FROM anon) THEN public.fn_ca_anonymous_seat_name((SELECT players FROM hh), s.p->>'userId')"
      );
      expect(d).toContain(
        "'avatarUrl',    CASE WHEN (SELECT v FROM anon) THEN NULL ELSE NULLIF(pr.arena_avatar_url, '') END"
      );
      expect(
        d.match(/CASE WHEN \(SELECT v FROM anon\) THEN NULL ELSE pr\.player_number::text END/g)
      ).toHaveLength(2);
      expect(d).toContain("'badBeatName',   CASE WHEN (SELECT v FROM anon) THEN 'Player' ELSE");
      expect(d).toContain("'handWinnerName',CASE WHEN (SELECT v FROM anon) THEN 'Player' ELSE");
      // The client keeps user-id-keyed markers off when the hand says so.
      expect(d.match(/'anonymousTable', \(SELECT v FROM anon\)/g)).toHaveLength(2);
      // No name resolution is left outside the anonymous branch.
      const resolved = d.match(/public\.fn_arena_name\(/g) ?? [];
      const guarded = d.match(/ELSE COALESCE\(public\.fn_arena_name\(/g) ?? [];
      expect(resolved.length).toBe(guarded.length);
    }
  });

  it('leaves anonymous-table hands out of every Nemesis aggregate', () => {
    const nemesis = definition(SQL, 'ca_player_nemesis')!;
    expect(
      nemesis.match(/AND NOT EXISTS \(SELECT 1 FROM anon_tables a WHERE a\.id = t\.table_id\)/g)
    ).toHaveLength(2);
    expect(nemesis).toContain(
      'AND NOT EXISTS (SELECT 1 FROM anon_tables a WHERE a.id = f.table_id)'
    );
    const byClub = definition(SQL, 'ca_player_nemesis_by_club')!;
    expect(
      byClub.match(/AND NOT EXISTS \(SELECT 1 FROM anon_tables a WHERE a\.id=ht\.table_id\)/g)
    ).toHaveLength(2);
    expect(byClub).toContain('AND NOT EXISTS (SELECT 1 FROM anon_tables a WHERE a.id=f.table_id)');
    expect(byClub).toContain(
      'SELECT hand_id,user_id,played_at,opponent_ids,funded_club,table_id FROM ('
    );
  });
});

const PAYOUTS: Array<[string, string, string]> = [
  [
    'bbj_atomic_payout_v2',
    'public.bbj_atomic_payout_v2(uuid,uuid,bigint,numeric,uuid,uuid,uuid[],uuid[],jsonb)',
    '20260907203446_bbj_preserves_parked_funding_and_replays_stored_obligations.sql',
  ],
  [
    'fn_bbj_mini_payout',
    'public.fn_bbj_mini_payout(uuid,uuid,bigint,text,uuid,uuid,uuid[],uuid[],jsonb)',
    '20260911140713_a_club_without_a_union_owns_its_mini_jackpot_switch.sql',
  ],
];

function anchoredEdit(sig: string): { needle: string; with: string; block: string } {
  const at = SQL.indexOf(`v_old text := pg_get_functiondef('${sig}'::regprocedure);`);
  expect(at, `${sig} is rewritten from its live text`).toBeGreaterThan(0);
  const block = SQL.slice(at, SQL.indexOf('END $', at));
  const lit = (name: string) => {
    const m = new RegExp(`${name} constant text := '((?:[^']|'')*)';`).exec(block);
    if (!m) throw new Error(`${name} missing for ${sig}`);
    return m[1].replace(/''/g, "'");
  };
  return { needle: lit('v_needle'), with: lit('v_with'), block };
}

describe('the jackpot payouts change only the stored display names', () => {
  it.each(PAYOUTS)(
    '%s: one anchored replacement of the bbj_winners name values',
    (name, sig, prevFile) => {
      const prev = previous(name);
      expect(prev.file).toBe(prevFile);
      // The full body is never re-sent: a stale copy could undo live money work.
      expect(definition(SQL, name)).toBeNull();
      const edit = anchoredEdit(sig);
      expect(prev.def.split(edit.needle).length - 1).toBe(1);
      const after = prev.def.replace(edit.needle, edit.with);
      const before = prev.def.split('\n');
      const changed = after.split('\n').filter((line, i) => line !== before[i]);
      expect(after.split('\n')).toHaveLength(before.length);
      expect(changed).toHaveLength(1);
      expect(changed[0]).toContain('fn_ca_anonymous_table_seat_name');
      // What changed is exactly two display names, each falling back to the name it wrote.
      const names = edit.with.match(
        /COALESCE\(public\.fn_ca_anonymous_table_seat_name\(p_table_id, p_hand_number, p_(loser|winner)_user_id\), v_(winner|loser)_name\)/g
      );
      expect(names).toHaveLength(2);
      expect(
        edit.with.replace(
          /COALESCE\(public\.fn_ca_anonymous_table_seat_name\([^)]*\), (v_\w+_name)\)/g,
          '$1'
        )
      ).toBe(edit.needle);
      // The migration proves it in the database too: undo the replacement, get the live text back.
      expect(edit.block).toContain(
        'IF replace(v_new, v_with, v_needle) IS DISTINCT FROM v_old THEN'
      );
      expect(edit.block).toMatch(/\/ length\(v_needle\) <> 1 THEN/);
    }
  );

  it('pairs each stored name with the same player the payout named before', () => {
    const main = anchoredEdit(PAYOUTS[0][1]).with;
    // bbj_atomic_payout_v2 resolves v_winner_name from p_loser_user_id (the bad-beat holder).
    expect(main).toContain('p_loser_user_id), v_winner_name)');
    expect(main).toContain('p_winner_user_id), v_loser_name)');
    expect(previous('bbj_atomic_payout_v2').def).toContain(
      'INTO v_winner_name FROM profiles WHERE id = p_loser_user_id'
    );
    const mini = anchoredEdit(PAYOUTS[1][1]).with;
    expect(mini).toContain('p_winner_user_id), v_winner_name)');
    expect(mini).toContain('p_loser_user_id), v_loser_name)');
    expect(previous('fn_bbj_mini_payout').def).toMatch(
      /INTO v_winner_name FROM public\.profiles pr WHERE pr\.id = p_winner_user_id/
    );
  });

  it('a display name can never stop a jackpot paying', () => {
    const helper = definition(SQL, 'fn_ca_anonymous_table_seat_name')!;
    expect(helper).toMatch(/EXCEPTION WHEN OTHERS THEN\s+RETURN NULL;/);
    expect(helper).not.toMatch(/SECURITY DEFINER/);
  });
});

describe('one definition of an anonymous seat', () => {
  it('matches the engine name and never asks what kind of player a seat is', () => {
    const seat = definition(SQL, 'fn_ca_anonymous_seat_name')!;
    expect(seat).toContain("'Player ' || ((e.value->>'seat')::integer)::text");
    expect(seat).toContain("'Player');");
    const engine = readFileSync(
      join(ROOT, 'server/src/engine/presentation/anonymousSeat.ts'),
      'utf8'
    );
    expect(engine).toContain("n > 0 ? `Player ${n}` : 'Player'");
    expect(definition(SQL, 'fn_ca_hand_is_anonymous')!).toContain(
      `p_players @> '[{"anonymous": true}]'::jsonb`
    );
    expect(SQL).not.toMatch(/is_horse|isHorse/);
  });

  it('is one transaction of functions only', () => {
    expect(SQL.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(SQL.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(SQL).not.toMatch(/^\s*(ALTER|CREATE|DROP)\s+(TABLE|INDEX|TRIGGER|POLICY)\b/im);
    expect(SQL).not.toMatch(/@install-window/);
  });
});
