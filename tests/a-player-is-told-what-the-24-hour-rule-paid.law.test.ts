/**
 * A PLAYER IS TOLD WHAT THE 24 HOUR RULE PAID (owner rule 2026-12-22).
 *
 * Dan, verbatim: "games are lost or voided 24 hours after they aren't played.
 * make that a rule as well. and it auto pays 1.5x there spin in chips if not
 * played". Migration 20261223021500 settles the game and records it in a
 * service-role table; nothing told the player. Migration 20261223045900 adds
 * the two doors the client's notice reads: one that lists the caller's own
 * unread settlements and one that marks them read.
 *
 * This law reads the migration's text and pins what must never drift: the
 * doors act only on the caller's own rows, only signed-in players may call
 * them, the acknowledgement is idempotent, no chip or diamond moves, and the
 * migration cannot install ahead of the table it reads. The behaviour itself
 * is run on a real PostgreSQL by
 * tests/unit/aPlayerIsToldWhatTheTwentyFourHourRulePaid.pg.test.ts.
 *
 * Registry: docs/laws.d/a-player-is-told-what-the-24-hour-rule-paid.md
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..');
const FILE = '20261223045900_a_player_is_told_what_the_24_hour_rule_paid.sql';
const raw = readFileSync(join(ROOT, 'supabase/migrations', FILE), 'utf8');
/** The statements, without comments. */
const sql = raw.replace(/^\s*--.*$/gm, '');
const body = (name: string) => {
  const from = sql.indexOf(`CREATE FUNCTION public.${name}(`);
  expect(from, `${name} is created`).toBeGreaterThan(-1);
  return sql.slice(from, sql.indexOf('$fn$;', from));
};
const NOTICES = 'fn_diamond_spins_unplayed_notices';
const ACK = 'fn_diamond_spins_unplayed_ack';

describe('a player is told what the 24 hour rule paid', () => {
  it('is one migration, installed after the rule it reads', () => {
    const versions = readdirSync(join(ROOT, 'supabase/migrations')).filter((f) =>
      /unplayed|24_hour_rule/.test(f)
    );
    expect(versions).toContain(FILE);
    expect(FILE > '20261223021500').toBe(true);
    expect(sql).toMatch(/to_regclass\('public\.diamond_spins_unplayed_settlements'\) IS NULL/);
    expect(sql).toContain('install 20261223021500 first');
    // It refuses a second installation rather than replacing a body silently.
    expect(sql).not.toMatch(/CREATE OR REPLACE FUNCTION/);
    expect(sql).toMatch(/^BEGIN;/m);
    expect(sql.trimEnd().endsWith('COMMIT;')).toBe(true);
  });

  it.each([NOTICES, ACK])('%s acts as the caller and on the caller alone', (name) => {
    const fn = body(name);
    expect(fn).toMatch(/SECURITY DEFINER/);
    expect(fn).toMatch(/SET search_path TO 'public', 'pg_temp'/);
    expect(fn).toMatch(/v_user uuid := auth\.uid\(\);/);
    expect(fn).toMatch(/IF v_user IS NULL THEN\s+RETURN jsonb_build_object\('ok', false/);
    expect(fn).toMatch(/s\.user_id = v_user/);
    expect(fn).toMatch(/s\.club_id = p_club_id/);
    // The caller never names whose rows to read.
    expect(fn).not.toMatch(/p_user/);
  });

  it('the list returns paid and finished settlements that paid something, unread, oldest first, twenty at most', () => {
    const fn = body(NOTICES);
    expect(fn).toMatch(/STABLE SECURITY DEFINER/);
    expect(fn).toMatch(/s\.outcome IN \('paid', 'finished'\)/);
    expect(fn).not.toMatch(/'voided'/);
    expect(fn).toMatch(/s\.paid_chips > 0 OR s\.paid_diamonds > 0/);
    expect(fn).toMatch(/NOT EXISTS \(SELECT 1 FROM public\.diamond_spins_unplayed_notice_acks k/);
    expect(fn).toMatch(/ORDER BY s\.settled_at, s\.ref_id\s+LIMIT 20/);
    for (const key of [
      'id',
      'kind',
      'game',
      'outcome',
      'paid_chips',
      'paid_diamonds',
      'won_at',
      'settled_at',
    ])
      expect(fn).toContain(`'${key}', n.`);
  });

  it('the acknowledgement is idempotent, bounded, and cannot name a row that is not the caller’s', () => {
    const fn = body(ACK);
    expect(fn).toMatch(/ON CONFLICT \(ref_id\) DO NOTHING/);
    expect(fn).toMatch(/cardinality\(p_ids\) > 100/);
    expect(fn).toMatch(/s\.ref_id = ANY \(p_ids\)/);
    // The only write is the acknowledgement row.
    expect(fn.match(/\b(INSERT INTO|UPDATE|DELETE FROM)\b/g)).toEqual(['INSERT INTO']);
    expect(fn).toMatch(
      /INSERT INTO public\.diamond_spins_unplayed_notice_acks \(ref_id, user_id\)/
    );
  });

  it('moves no chip and no diamond, and leaves the rule’s own table as it found it', () => {
    expect(sql).not.toMatch(
      /fn_diamond_game_pay_chips|add_diamonds_to_balance|deduct_diamonds|chip_ledger|fn_ca_mint|fn_ca_burn/
    );
    expect(sql).not.toMatch(/ALTER TABLE public\.diamond_spins_unplayed_settlements/);
    // Outside the probe, whose fixture row is undone before COMMIT.
    const installed =
      sql.slice(0, sql.indexOf('DO $probe$')) + sql.slice(sql.indexOf('END $probe$;'));
    expect(installed).not.toMatch(
      /(UPDATE|DELETE FROM|INSERT INTO) public\.diamond_spins_unplayed_settlements/
    );
    expect(sql).toMatch(/RAISE EXCEPTION 'probe-unwind';\s+EXCEPTION WHEN raise_exception THEN/);
    expect(sql).not.toMatch(/cron\./);
  });

  it('only a signed-in player may call the doors, and no client role may touch the tables', () => {
    for (const signature of [`${NOTICES}(uuid)`, `${ACK}(uuid, uuid[])`]) {
      expect(sql).toContain(
        `REVOKE ALL ON FUNCTION public.${signature} FROM PUBLIC, anon, authenticated, service_role;`
      );
      expect(sql).toContain(`GRANT EXECUTE ON FUNCTION public.${signature} TO authenticated;`);
    }
    expect(sql.match(/GRANT EXECUTE ON FUNCTION[^;]*;/g)).toHaveLength(2);
    expect(sql).toContain(
      'ALTER TABLE public.diamond_spins_unplayed_notice_acks ENABLE ROW LEVEL SECURITY;'
    );
    expect(sql).toContain(
      'REVOKE ALL ON TABLE public.diamond_spins_unplayed_notice_acks FROM PUBLIC, anon, authenticated, service_role;'
    );
    expect(sql).not.toMatch(/GRANT [^;]*ON TABLE[^;]*TO (anon|authenticated)/);
  });

  it('states how production proves it is installed', () => {
    expect(raw).toMatch(
      /^-- @live-proof: .*fn_diamond_spins_unplayed_notices.*fn_diamond_spins_unplayed_ack.*diamond_spins_unplayed_notice_acks/m
    );
  });
});
