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
 * and diamonds only through the audited doors (fn_wheel_bonus_guarantee for
 * the amount, fn_diamond_game_pay_chips for the award, fn_wheel_plinko_release
 * for a batch, fn_choice_act for an open round, fn_wheel_diamond_cards_pick
 * for a card), that an award whose owner left the club is voided without a
 * payment, that an open round's day runs from the player's last move without
 * touching the sealed round, that the horse club split's departure check names
 * unfinished Diamond Spins work, that the browser cannot call the rule, and
 * that no later migration unschedules it.
 *
 * The behaviour itself runs on a real PostgreSQL in
 * tests/unit/anUnplayedDiamondSpinsGameSettlesAfterADay.pg.test.ts.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { functionBody, migrationFiles, readMigration } from './helpers/migrations';

const MIGRATION = '20261223021500_an_unplayed_diamond_spins_game_pays_its_guarantee_after_24h.sql';
const NAME = 'fn_diamond_spins_expire_unplayed';
const FN = `public.${NAME}`;
const JOB = 'diamond-spins-unplayed-games-24h';
const PREFLIGHT = 'fn_ca_horse_club_split_preflight';
/** md5(prosrc) of production's bodies on 2026-12-23, as the migration pins them. */
const IMMUTABLE_MD5 = '79d92490b9c8c48f0c64bf4a93745ad1';
const PREFLIGHT_MD5 = '7304cccb250272b9b31ad4c56042ba48';
const sql = readMigration(MIGRATION);
const body = functionBody(sql, NAME);
const laterMigrations = () => migrationFiles().filter((f) => f > MIGRATION);

describe('an unplayed Diamond Spins game pays its guarantee after a day', () => {
  it('is the owner rule: twenty-four hours', () => {
    expect(body).toContain("clock_timestamp() - interval '24 hours'");
    expect(body).toContain("w.status = 'pending' AND w.created_at < v_cutoff");
    expect(body).toContain(
      'NOT p.complete AND p.sealed_result IS NOT NULL AND w.created_at < v_cutoff'
    );
    expect(body).toContain("c.status = 'pending' AND c.created_at < v_cutoff");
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
    // One payment call in the whole rule: every other chip moves inside a game's own door.
    expect(body.match(/fn_diamond_game_pay_chips\(/g)).toHaveLength(1);
  });

  it('voids an award whose owner left the club, without a payment', () => {
    expect(body).toContain("COALESCE(m.status, 'active') IN ('active', 'approved')");
    expect(body).toContain("CASE WHEN v_member THEN 'paid' ELSE 'voided' END");
    expect(sql).toContain("CHECK (outcome <> 'voided' OR (paid_chips = 0 AND paid_diamonds = 0))");
  });

  it('releases the whole reservation with the award', () => {
    expect(body).toContain('SET reserved_chips = reserved_chips - a.reserved_chips');
    expect(body).toContain(
      "UPDATE public.wheel_bonus_awards SET status = 'expired' WHERE id = a.id;"
    );
    // The only pool arithmetic in the rule is the unstarted award's own reservation.
    expect(body.match(/UPDATE public\.diamond_game_pools/g)).toHaveLength(1);
  });

  it('drops the rest of a Plinko batch through its own door, once per step', () => {
    expect(body).toContain('v_res := public.fn_wheel_plinko_release(v_id,');
    expect(body).toContain(
      "md5('unplayed-24h:' || v_id || ':' || s.released_count || ':' || v_all)::uuid, v_all);"
    );
    expect(body).not.toContain('UPDATE public.wheel_plinko_sessions');
    expect(body).not.toContain('INTO public.wheel_plinko_releases');
  });

  it("finishes an open round through the player's own door", () => {
    expect(body).toContain("public.fn_choice_act(r.id, 'pick', 0, 0)");
    expect(body).toContain("public.fn_choice_act(r.id, 'cashout', NULL, cardinality(r.picked))");
    expect(body).not.toContain('UPDATE public.diamond_choice_rounds');
  });

  it('holds the doors it only calls to their contract, not to a body another lane may change', () => {
    for (const door of [
      'public.fn_choice_act(uuid,text,integer,integer)',
      'public.fn_wheel_plinko_release(uuid,uuid,boolean)',
      'public.fn_wheel_diamond_cards_pick(uuid,smallint)',
    ]) {
      expect(sql).toContain(`to_regprocedure('${door}') IS NULL`);
    }
    expect(sql).toContain("AND p.prorettype <> 'jsonb'::regtype) THEN");
    // Pinned: the guard it must not weaken (before and after) and the three functions it redefines
    // (preimage and post-image). No door it only calls.
    const pinned = [
      ...sql.matchAll(
        /p\.oid = 'public\.(\w+)\([^)]*\)'::regprocedure\)\s+IS DISTINCT FROM '[0-9a-f]{32}'/g
      ),
    ].map((m) => m[1]);
    expect(pinned.sort()).toEqual(
      [
        'fn_choice_immutable',
        'fn_choice_immutable',
        PREFLIGHT,
        PREFLIGHT,
        'fn_wheel_bonus_state',
        'fn_wheel_bonus_state',
        'fn_wheel_v2_welcome_spent',
        'fn_wheel_v2_welcome_spent',
      ].sort()
    );
  });

  it('picks an unpicked Diamonds card through its own door', () => {
    expect(body).toContain('v_res := public.fn_wheel_diamond_cards_pick(v_id, 1::smallint);');
    expect(body).not.toContain('UPDATE public.wheel_card_awards');
    expect(body).not.toContain('fn_wheel_finance_prize');
    // Awards, batches and rounds are settled before cards, so an earlier prize never blocks the queue.
    expect(body.indexOf('fn_wheel_diamond_cards_pick')).toBeGreaterThan(
      body.indexOf("public.fn_choice_act(r.id, 'cashout'")
    );
  });

  it("counts an open round's day from the player's last move, read again under the round's locks", () => {
    expect(body).toContain("c.status = 'open' AND COALESCE(mv.moved_at, c.created_at) < v_cutoff");
    expect(body).not.toContain("c.status = 'open' AND c.created_at < v_cutoff");
    // fn_choice_act's own order, then the idle time once more before anything moves.
    const config = body.indexOf('FROM public.diamond_game_configs WHERE host_id = r.host_id');
    const pool = body.indexOf('FROM public.diamond_game_pools WHERE host_id = r.host_id');
    const cover = body.indexOf('public.fn_diamond_game_cover_lock(r.host_id, r.host_kind)');
    const round = body.indexOf('FROM public.diamond_choice_rounds WHERE id = v_id FOR UPDATE');
    const recheck = body.indexOf('r.created_at) >= v_cutoff THEN');
    const act = body.indexOf('public.fn_choice_act(');
    expect(config).toBeGreaterThan(-1);
    expect(pool).toBeGreaterThan(config);
    expect(cover).toBeGreaterThan(pool);
    expect(round).toBeGreaterThan(cover);
    expect(recheck).toBeGreaterThan(round);
    expect(act).toBeGreaterThan(recheck);
  });

  it('records the last move beside the sealed round and does not weaken its immutability', () => {
    expect(sql).toContain('CREATE TABLE public.diamond_choice_round_moves (');
    expect(sql).toMatch(
      /CREATE TRIGGER diamond_choice_round_moved\s+AFTER UPDATE OF picked ON public\.diamond_choice_rounds\s+FOR EACH ROW WHEN \(NEW\.picked IS DISTINCT FROM OLD\.picked\)\s+EXECUTE FUNCTION public\.fn_choice_round_moved\(\);/
    );
    const moved = functionBody(sql, 'fn_choice_round_moved');
    expect(moved).toContain('RETURN NULL;');
    expect(moved).not.toMatch(/\bUPDATE\s+public\./);
    // The sealed round's guard is neither redefined, dropped, disabled nor replaced by this migration.
    expect(sql).not.toMatch(/FUNCTION\s+public\.fn_choice_immutable/i);
    expect(sql).not.toMatch(/DROP\s+TRIGGER/i);
    expect(sql).not.toMatch(/(DISABLE|ENABLE)\s+(ALWAYS\s+|REPLICA\s+)?TRIGGER/i);
    expect(sql).not.toMatch(/ALTER\s+TABLE\s+public\.diamond_choice_rounds/i);
    expect(sql).not.toContain('session_replication_role');
    // It refuses a different guard before it starts and checks the same guard after its own DDL.
    expect(sql.match(new RegExp(`IS DISTINCT FROM '${IMMUTABLE_MD5}'`, 'g'))).toHaveLength(2);
    expect(sql).toContain("t.tgname = 'diamond_choice_immutable' AND t.tgenabled = 'O'");
    expect(sql.indexOf('$post$')).toBeGreaterThan(
      sql.indexOf('CREATE TRIGGER diamond_choice_round_moved')
    );
  });

  it("locks an unstarted award in the bonus start's order and waits out the maintenance break", () => {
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
    // Added NOT VALID and validated in the same migration: no rule is left unchecked.
    for (const constraint of ['wheel_bonus_awards_status_check', 'wheel_bonus_awards_check2']) {
      expect(sql).toContain(
        `ALTER TABLE public.wheel_bonus_awards VALIDATE CONSTRAINT ${constraint};`
      );
    }
    expect(sql).toMatch(
      /status = 'expired'\s+AND commit_id IS NULL\s+AND request IS NULL\s+AND result IS NULL/
    );
  });

  it('is closed to the browser and scheduled every ten minutes', () => {
    expect(sql).toContain(
      `REVOKE ALL ON FUNCTION ${FN}(integer) FROM PUBLIC, anon, authenticated;`
    );
    expect(sql).toContain(`GRANT EXECUTE ON FUNCTION ${FN}(integer) TO service_role;`);
    expect(sql).toContain(`SELECT cron.schedule('${JOB}', '2-59/10 * * * *',`);
    expect(sql).toContain(`VALUES ('cron', '${JOB}',`);
    for (const table of ['diamond_spins_unplayed_settlements', 'diamond_choice_round_moves']) {
      expect(sql).toContain(`ALTER TABLE public.${table} ENABLE ROW LEVEL SECURITY;`);
      expect(sql).toContain(
        `REVOKE ALL ON TABLE public.${table} FROM PUBLIC, anon, authenticated, service_role;`
      );
    }
  });

  it("the horse club split's departure check names unfinished Diamond Spins work, and changes nothing else", () => {
    // functionBody returns the body behind its opening dollar quote.
    const preflight = functionBody(sql, PREFLIGHT).replace(/^\$function\$/, '');
    expect(preflight).toContain("'blocker','horse_unfinished_diamond_spins'");
    expect(preflight).toContain('public.fn_wheel_bonus_unfinished(a)');
    expect(preflight).toContain("FROM public.diamond_choice_rounds r WHERE r.status = 'open'");
    expect(preflight).toContain("FROM public.wheel_card_awards c WHERE c.status = 'pending'");
    expect(preflight).toContain('FROM public.wheel_plinko_sessions s WHERE NOT s.complete');
    expect(preflight).toContain(
      'w.club_id IS DISTINCT FROM public.fn_ca_horse_assigned_club(w.user_id)'
    );
    expect(sql).toContain(`IS DISTINCT FROM '${PREFLIGHT_MD5}'`);
    // Take the one declaration and the one blocker back out: what is left is production's body, byte for byte.
    const start = preflight.indexOf('  -- Unfinished Diamond Spins work blocks a departure');
    const end = preflight.indexOf("  RETURN jsonb_build_object('ready',");
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const original = (preflight.slice(0, start) + preflight.slice(end)).replace(
      '  v_owed jsonb;\n  v_spins bigint;\n',
      '  v_owed jsonb;\n'
    );
    expect(createHash('md5').update(original).digest('hex')).toBe(PREFLIGHT_MD5);
  });

  it('serves no expired award to a game page, whose parser knows only pending and redeemed', () => {
    const patch = sql.slice(sql.indexOf('DO $patch$'), sql.indexOf('$patch$;'));
    // Both reads of the player's awards leave it out: the award itself and the list.
    expect(patch).toContain("AND status<>'expired' AND (p_award_id IS NULL OR id=p_award_id)");
    expect(patch).toContain("AND game=p_game AND status<>'expired' ORDER BY");
    expect(patch).toContain("x.status='expired') THEN RETURN");
    // Each filter is found exactly once in production's pinned body, and no quote is restated here.
    expect(patch).toContain('<> 1 THEN');
    expect(sql).not.toMatch(/FUNCTION\s+public\.fn_wheel_bonus_state\(p_club_id/);
    const parser = readFileSync(
      resolve(__dirname, '../src/services/WheelBonusEntryService.ts'),
      'utf8'
    );
    expect(parser).toContain("!['pending', 'redeemed'].includes(award.status)");
  });

  it('an expired welcome award holds only what it paid of the welcome budget', () => {
    const spent = functionBody(sql, 'fn_wheel_v2_welcome_spent');
    const expired = spent.indexOf("WHEN a.status='expired' THEN");
    expect(expired).toBeGreaterThan(-1);
    expect(spent.indexOf("WHEN a.status<>'redeemed' THEN a.reserved_chips")).toBeGreaterThan(
      expired
    );
    expect(spent).toContain('FROM public.diamond_spins_unplayed_settlements u WHERE u.ref_id=a.id');
  });

  it('no later migration unschedules the rule, drops its parts or loses the departure blocker', () => {
    for (const file of laterMigrations()) {
      const later = readMigration(file);
      expect(later, file).not.toMatch(new RegExp(`cron\\.unschedule\\(\\s*'${JOB}'`));
      expect(later, file).not.toMatch(/DROP FUNCTION[^;]*fn_diamond_spins_expire_unplayed/);
      expect(later, file).not.toMatch(/DROP TRIGGER[^;]*diamond_choice_round_moved/);
      expect(later, file).not.toMatch(
        /DROP (TABLE|FUNCTION)[^;]*(diamond_choice_round_moves|fn_choice_round_moved)/
      );
      if (new RegExp(`FUNCTION\\s+public\\.${PREFLIGHT}\\s*\\(`, 'i').test(later)) {
        expect(functionBody(later, PREFLIGHT), file).toContain('horse_unfinished_diamond_spins');
      }
      for (const reader of ['fn_wheel_bonus_state', 'fn_wheel_v2_welcome_spent']) {
        if (new RegExp(`FUNCTION\\s+public\\.${reader}\\s*\\(`, 'i').test(later)) {
          expect(functionBody(later, reader), `${file} ${reader}`).toContain("'expired'");
        }
      }
    }
  });
});
