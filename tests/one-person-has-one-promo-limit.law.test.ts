/**
 * LAW: ONE PERSON HAS ONE PROMO LIMIT, AT EVERY DOOR (2026-12-25).
 *
 * WHY THIS BROKE: the stake limit was attached to cash tables, so a tournament or
 * a spin took the whole promo in one entry. The 10x cashout limit was summed per
 * club and per account, so a second one started it again. The shared-device
 * signal compared an id minted per account. The tests used one club, one account
 * and cash tables only. Entries here are real charges through the ledger hook.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  PROMO_EVENTS,
  PROMO_NEIGHBOURS,
  PROMO_RULES,
  PROMO_WORLD,
} from './helpers/promoRulesInForce';
import { PromoStory } from './helpers/promoStory';

const STEPS = [
  '_promo_only_cashouts_are_approved_from_the_15th.sql',
  '_players_and_owners_hear_before_a_promo_deadline.sql',
  '_one_person_has_one_promo_limit.sql',
];
let old: PromoStory;
let now: PromoStory;
beforeAll(() => {
  old = PromoStory.start(PROMO_RULES, PROMO_NEIGHBOURS);
  now = PromoStory.start(PROMO_RULES, PROMO_NEIGHBOURS);
  for (const story of [old, now]) story.play(PROMO_EVENTS + PROMO_WORLD);
  for (const step of STEPS) now.migrate(step);
}, 240_000);
afterAll(() => {
  old?.stop();
  now?.stop();
});

const enter = (s: PromoStory, who: string, chips: number, kind = 'tournament_buyin') =>
  s.refusal(`select l_enter('${who}','t-${who}-${chips}-${kind}',${chips},1,'${kind}');`);
const ask = (s: PromoStory, who: string, chips: number, club = 'cl()') =>
  s.refusal(`insert into cashout_requests(id,club_id,player_id,amount,status,created_at)
    values(gen_random_uuid(),${club},lu('${who}'),${chips},'pending',now());`);

describe('tournament entries', () => {
  const promo300 = `select l_new('c'); select l_promo('c',300);`;
  it('fails on the body it replaces: one entry takes 200 of the promo', () => {
    old.play(promo300);
    expect(enter(old, 'c', 200)).toBeNull();
  });

  it('50 is allowed and more is refused, for buy-ins, rebuys and add-ons', () => {
    now.play(promo300);
    expect(enter(now, 'c', 50)).toBeNull();
    for (const kind of ['tournament_buyin', 'tournament_rebuy', 'rebuy', 'reentry', 'addon'])
      expect(enter(now, 'c', 50.01, kind), kind).toContain('Limited To Entries Up To 50 Chips');
    expect(now.play(`select chip_balance from club_members where user_id=lu('c');`)).toMatch(
      /^250(\.00)?$/
    );
  });

  it('a depositor, a cleared promo, a horse and a given ticket are not limited', () => {
    now.play(`select l_new('d'); select l_promo('d',100); select l_dep('d',25);
      select l_new('e'); select l_promo('e',60); select l_fee('e',240); select l_settle('e');
      select l_new('h'); select l_promo('h',100); update profiles set is_horse=true where id=lu('h');`);
    for (const who of ['d', 'e', 'h']) expect(enter(now, who, 55), who).toBeNull();
    expect(
      now.refusal(`begin; select set_config('app.ca_promo_ticket_receipt',gen_random_uuid()::text,true);
        select fn_ca_promo_assert_entry_cap(cl(),lu('c'),100); commit;`)
    ).toBeNull();
  });
});

describe('the 10x cashout limit', () => {
  const pair = `select l_new('f'); select l_promo('f',10); select l_new('g'); select l_promo('g',10);
    insert into ca_browser_bindings values('browser',lu('f')),('browser',lu('g'));`;
  it('fails on the body it replaces: a second account starts a second limit', () => {
    old.play(pair);
    expect(ask(old, 'f', 100)).toBeNull();
    expect(ask(old, 'g', 100)).toBeNull();
  });

  it('linked accounts share one; a shared internet address links nobody', () => {
    now.play(`${pair} select l_new('x'); select l_promo('x',10);
      insert into club_invite_promo_offers values(lu('f'),'p1',null,'ip'),(lu('x'),'p2',null,'ip');`);
    expect(ask(now, 'f', 70)).toBeNull();
    expect(ask(now, 'g', 31)).toContain('cashier_promo_only_max_cap');
    expect(ask(now, 'g', 30)).toBeNull();
    expect(ask(now, 'x', 100)).toBeNull();
    expect(now.play(`select fn_ca_promo_cluster_matches(lu('f'))->'signals';`)).toContain(
      'shared_device'
    );
  });

  it('the largest club sets it, and every club shares it', () => {
    now.play(`select l_new('k'); select l_promo('k',10);
      do $$declare cols text; begin
        select string_agg(quote_ident(column_name),',') into cols from information_schema.columns
         where table_name='ca_promo_play_through_grants' and is_generated='NEVER' and column_name not in ('id','club_id','source_ref','source_ledger_id');
        execute format('insert into ca_promo_play_through_grants(club_id,source_ref,source_ledger_id,%s)
          select md5(''club2'')::uuid,''second-club'',gen_random_uuid(),%s from ca_promo_play_through_grants where user_id=lu(''k'')',cols,cols);
      end$$;`);
    expect(now.play(`select cap from fn_ca_promo_cap_state(lu('k'));`)).toBe('100.00');
    expect(ask(now, 'k', 60)).toBeNull();
    expect(ask(now, 'k', 41, "md5('club2')::uuid")).toContain('cashier_promo_only_max_cap');
  });

  it('the player and the staff card are told the same number the cashout enforces', () => {
    const card = JSON.parse(
      now
        .play(
          `select set_config('lab.me',lu('boss')::text,false);
        select fn_cashier_player_cashout_verification(cl(),lu('g'));`
        )
        .split('\n')
        .pop()!
    );
    expect(card.promo_cap_remaining).toBe(0);
    const body = now.play(
      `select prosrc from pg_proc where oid='public.fn_ca_my_cashout_timeline(uuid,integer)'::regprocedure;`
    );
    expect(body).toContain('fn_ca_promo_cap_state(v_me)');
  });
});
