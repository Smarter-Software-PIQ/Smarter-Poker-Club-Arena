import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { carriedPast } from './helpers/laterBodies';
import { migrationCorpus } from './helpers/migrationCorpus';

/**
 * LAW: A SEAT DOOR NEVER KEEPS ITS OWN COPY OF A RULE (2027-01-02).
 *
 * The rebuy seat had its own sum of the chips bought in. When the Early Bird bonus was taught to
 * fn_ca_tournament_chip_supply on December 30, that copy was not, and the next day three players were refused a
 * rebuy. The seat-move guard had its own idea of a locked promo and held a busted player's chair. Each now asks the
 * function that owns the answer. The behaviour is proved on PostgreSQL by
 * tests/unit/theSeatDoorsAskTheOneQuestion.pg.test.ts, which installs the two fixes; this carries every later
 * migration onto both bodies, so a copy cannot come back in a file that test never installs.
 *
 * Nobody adds up entries, rebuys and add-ons for themselves. fn_ca_tournament_chip_supply does it, and one other
 * function may: fn_spin_chip_conservation_check, because a Spin has no Early Bird bonus to leave out.
 *
 * Registry: docs/laws.d/a-seat-door-never-keeps-its-own-copy-of-a-rule.md
 */
const corpus = migrationCorpus();
const plain = (sql: string) => sql.replace(/--[^\n]*/g, '').replace(/\s+/g, ' ');
const bodyAfter = (suffix: string, name: string, before: string) => {
  const fix = corpus.find((m) => m.name.endsWith(suffix))!;
  let body = before;
  for (const [, , , was, now] of fix.sql.matchAll(
    /(\$o(\d)\$)([\s\S]*?)\1;[\s\S]*?\$n\2\$([\s\S]*?)\$n\2\$/g
  )) {
    expect(body, 'the fix no longer meets the line it replaces').toContain(was);
    body = body.replace(was, () => now);
  }
  return plain(carriedPast(fix.name.slice(0, 14), name, body));
};

it('the rebuy seat asks the one chip supply', () => {
  const functions = JSON.stringify(
    JSON.parse(
      readFileSync(
        join(__dirname, '../scripts/ci/fixtures/rebuy-never-pauses/preimages.json'),
        'utf8'
      )
    )
  );
  const start = functions.indexOf(
    'CREATE OR REPLACE FUNCTION public.fn_ca_assign_tournament_player_seat_locked('
  );
  const before = JSON.parse(`"${/^(?:[^"\\]|\\.)*/.exec(functions.slice(start))![0]}"`) as string;
  const body = bodyAfter(
    '_a_rebuy_is_seated_against_the_one_chip_supply.sql',
    'fn_ca_assign_tournament_player_seat_locked',
    before
  );
  expect(body).toContain('v_cap_chips:=public.fn_ca_tournament_chip_supply(p_tournament_id);');
  expect(body, 'a second count of the chips bought in').not.toMatch(
    /rebuy_chips|addon_chips|early_bird_chips/
  );
  expect(body).toContain('(v_live_total-v_own_live+v_stack)>v_cap_chips');
});

it('the seat-move guard asks what the hand commit calls locked', () => {
  const before =
    /CREATE OR REPLACE FUNCTION smarter_private\.fn_moved_seat_leaves_no_locked_promo_position\(\)[\s\S]*?\$function\$[\s\S]*?\$function\$/.exec(
      corpus.find((m) => m.name.endsWith('_a_moved_seat_never_leaves_a_locked_promo_position.sql'))!
        .sql
    )![0];
  const body = bodyAfter(
    '_a_freed_promo_never_holds_a_busted_seat.sql',
    'fn_moved_seat_leaves_no_locked_promo_position',
    before
  );
  expect(body).toContain("public.fn_ca_promo_locked_at(q.club_id, u, 'table_stack', t) > 0");
  expect(body).toContain('public.ca_promo_profit_overrides o WHERE o.grant_id = c.grant_id');
  expect(body).toContain("RAISE EXCEPTION 'promo_position_left_behind_by_seat_move'");
});

/** Rebuys times their chips: the line every copy of the sum has. */
const SUM = /rebuys[^;]{0,120}\*[^;]{0,60}rebuy_chips/i;
const MAY_ADD_IT_UP = ['fn_ca_tournament_chip_supply', 'fn_spin_chip_conservation_check'];
/** Each function a file writes, with its body; text outside one is kept under an empty name. */
const written = (sql: string) =>
  sql
    .replace(/--[^\n]*/g, '')
    .split(/(?=CREATE (?:OR REPLACE )?FUNCTION )/i)
    .map((part) => ({
      name: /^CREATE (?:OR REPLACE )?FUNCTION (?:\w+\.)?"?(\w+)/i.exec(part)?.[1] ?? '',
      part,
    }));

it('the original paid entry asks the one chip supply', () => {
  const preimages = JSON.parse(
    readFileSync(join(__dirname, '../scripts/ci/fixtures/one-chip-supply/preimages.json'), 'utf8')
  ) as Record<string, string>;
  const body = bodyAfter(
    '_an_original_paid_entry_reads_the_one_chip_supply.sql',
    'fn_ca_resume_original_paid_tournament_entry',
    preimages['public.fn_ca_resume_original_paid_tournament_entry(uuid,jsonb)']
  );
  expect(body).toContain(
    "supply:=acknowledged_supply-COALESCE((acknowledgement->>'chips')::numeric,0);"
  );
  expect(body).not.toMatch(SUM);
});

it('no function adds up the chips bought in for itself', () => {
  // Production on December 3: the supply, the Spin check, and the two copies fixed on January 2.
  const baseline = readFileSync(
    join(__dirname, '../supabase/bootstrap/pokeriq-20261203.sql'),
    'utf8'
  );
  const copies = written(baseline).filter((f) => SUM.test(f.part));
  expect([...new Set(copies.map((f) => f.name))].sort()).toEqual([
    'fn_ca_assign_tournament_player_seat_locked',
    'fn_ca_resume_original_paid_tournament_entry',
    'fn_ca_tournament_chip_supply',
    'fn_spin_chip_conservation_check',
  ]);
  const last = corpus.find((m) =>
    m.name.endsWith('_an_original_paid_entry_reads_the_one_chip_supply.sql')
  )!.name;
  for (const later of corpus.filter((m) => m.name > last)) {
    for (const { name, part } of written(later.sql)) {
      if (!SUM.test(part) || MAY_ADD_IT_UP.includes(name)) continue;
      // An edit in place names the function it edits.
      const edits = name === '' && MAY_ADD_IT_UP.some((allowed) => part.includes(allowed));
      expect(edits, `${later.name} ${name} adds up the chips bought in for itself`).toBe(true);
    }
  }
});
