/**
 * AN UNPLAYED DIAMOND SPINS GAME PAYS ITS GUARANTEE AFTER A DAY (2026-12-22).
 *
 * Owner rule (Dan, 2026-12-22 19:47 Chicago): "games are lost or voided 24
 * hours after they aren't played ... and it auto pays 1.5x there spin in
 * chips if not played".
 *
 * Before migration 20261223021500 a bonus game won on the wheel could end only
 * by its owner playing it. Five horses suspended from their club on 2026-11-09
 * held Mines awards nobody could start (6,641.20 chips of Midway cover
 * reserved for ever), two people left Donkey Cross rounds open and two never
 * started an award. Crash alone had a rule (20260923173830).
 *
 * The law pins that the rule exists, that it is 24 hours, that it moves chips
 * only through the audited doors (fn_wheel_bonus_guarantee for the amount,
 * fn_diamond_game_pay_chips for the award, fn_choice_act for an open round),
 * that an award whose owner left the club is voided without a payment, that
 * the browser cannot call it, and that no later migration unschedules it.
 */
import { describe, expect, it } from 'vitest';
import { functionBody, migrationFiles, readMigration } from './helpers/migrations';

const MIGRATION =
  '20261223021500_an_unplayed_diamond_spins_game_pays_its_guarantee_after_a_day.sql';
const NAME = 'fn_diamond_spins_expire_unplayed';
const FN = `public.${NAME}`;
const JOB = 'diamond-spins-unplayed-games-24h';
const sql = readMigration(MIGRATION);
const body = functionBody(sql, NAME);

describe('an unplayed Diamond Spins game pays its guarantee after a day', () => {
  it('is the owner rule: twenty-four hours from the win', () => {
    expect(body).toContain("clock_timestamp() - interval '24 hours'");
    expect(body).toContain("w.status = 'pending' AND w.created_at < v_cutoff");
    expect(body).toContain("c.status = 'open' AND c.created_at < v_cutoff");
  });

  it('pays the sealed 150% guarantee and nothing it computed itself', () => {
    expect(body).toContain(
      "v_pay := (public.fn_wheel_bonus_guarantee(a)->>'wheel_minimum_payout_chips')::numeric;"
    );
    expect(body).toContain('v_pay > a.reserved_chips');
    expect(body).toContain('PERFORM public.fn_diamond_game_pay_chips(');
    expect(body).toContain("'unplayed-prize:' || a.id");
    // No arithmetic on a prize: the only numbers are the pool's own counters.
    expect(body).not.toMatch(/v_pay\s*:=\s*[^;]*[*/]/);
  });

  it('voids an award whose owner left the club, without a payment', () => {
    expect(body).toContain("COALESCE(m.status, 'active') IN ('active', 'approved')");
    expect(body).toContain("CASE WHEN v_member THEN 'paid' ELSE 'voided' END");
    expect(sql).toContain("CHECK (outcome <> 'voided' OR paid_chips = 0)");
  });

  it('releases the whole reservation with the award', () => {
    expect(body).toContain('SET reserved_chips = reserved_chips - a.reserved_chips');
    expect(body).toContain(
      "UPDATE public.wheel_bonus_awards SET status = 'expired' WHERE id = a.id;"
    );
  });

  it("finishes an open round through the player's own door", () => {
    expect(body).toContain("public.fn_choice_act(r.id, 'pick', 0, 0)");
    expect(body).toContain("public.fn_choice_act(r.id, 'cashout', NULL, cardinality(r.picked))");
    expect(body).not.toContain('UPDATE public.diamond_choice_rounds');
  });

  it("locks in the bonus start's order and waits out the maintenance break", () => {
    const award = body.indexOf('FROM public.wheel_bonus_awards WHERE id = v_id FOR UPDATE');
    const config = body.indexOf('FROM public.diamond_game_configs WHERE host_id = a.host_id');
    const pool = body.indexOf('FROM public.diamond_game_pools WHERE host_id = a.host_id');
    const cover = body.indexOf('public.fn_diamond_game_cover_lock(a.host_id, a.host_kind)');
    expect(award).toBeGreaterThan(-1);
    expect(config).toBeGreaterThan(award);
    expect(pool).toBeGreaterThan(config);
    expect(cover).toBeGreaterThan(pool);
    expect(body).toContain('IF public.fn_platform_frozen() THEN');
  });

  it('an expired award is a legal, empty end state', () => {
    expect(sql).toContain("'redeemed'::text, 'expired'::text");
    expect(sql).toMatch(
      /status = 'expired'\s+AND commit_id IS NULL\s+AND request IS NULL\s+AND result IS NULL/
    );
  });

  it('is closed to the browser and scheduled every ten minutes', () => {
    expect(sql).toContain(
      `REVOKE ALL ON FUNCTION ${FN}(integer) FROM PUBLIC, anon, authenticated;`
    );
    expect(sql).toContain(`GRANT EXECUTE ON FUNCTION ${FN}(integer) TO service_role;`);
    expect(sql).toContain(`SELECT cron.schedule('${JOB}', '7-59/10 * * * *',`);
    expect(sql).toContain(`VALUES ('cron', '${JOB}',`);
  });

  it('no later migration unschedules the rule or drops its function', () => {
    for (const file of migrationFiles().filter((f) => f > MIGRATION)) {
      const later = readMigration(file);
      expect(later, file).not.toMatch(new RegExp(`cron\\.unschedule\\(\\s*'${JOB}'`));
      expect(later, file).not.toMatch(/DROP FUNCTION[^;]*fn_diamond_spins_expire_unplayed/);
    }
  });
});
