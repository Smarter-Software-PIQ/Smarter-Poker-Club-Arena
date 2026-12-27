/**
 * LAW: A DEPOSIT KEEPS THE PROMO RULES, AND 100 DEPOSITED ENDS THE 10X LIMIT (2026-12-25).
 *
 * WHY THIS BROKE: every rule asked "has he deposited?" of the account, so 25 chips
 * switched them all off and a promo run up to 1,000 left in a day. Dan: the rules
 * stay on after a deposit, and the promo cashout limit ends once he has deposited 100. Each
 * rule now follows the promo chips. His own chips are never held to one.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  installWhole4x,
  PROMO_EVENTS,
  PROMO_NEIGHBOURS,
  PROMO_RULES,
  PROMO_WORLD,
} from './helpers/promoRulesInForce';
import { PromoStory } from './helpers/promoStory';

const BEFORE = [
  '_promo_only_cashouts_are_approved_from_the_15th.sql',
  '_players_and_owners_hear_before_a_promo_deadline.sql',
  '_one_person_has_one_promo_limit.sql',
  '_a_deposit_cashed_out_unplayed_is_no_deposit.sql',
  '_owners_see_what_promos_cost_and_what_is_due.sql',
];
const RULE = '_a_deposit_keeps_the_promo_rules_and_100_ends_the_ten_times_l.sql';
const WORLD = `
  create table if not exists union_clubs(union_id uuid, club_id uuid);
  alter table ca_club_rake_daily_user add column if not exists day date;
  create or replace function fn_is_union_operator(uuid, uuid) returns boolean language sql as 'select false';`;
const DOORS = '_every_way_out_follows_the_promo_chips_after_a_deposit.sql';
const PAYOUT_WORLD = `
  create table if not exists promo_notice_expiry_48h(grant_id uuid primary key,
    notification_id uuid unique, sent_at timestamptz not null default clock_timestamp());`;
let old: PromoStory;
let now: PromoStory;
const inForce = (from: string) =>
  now.play(`update ca_promo_only_policy set deposit_keeps_rules_from=${from};`);

beforeAll(() => {
  old = PromoStory.start(PROMO_RULES, PROMO_NEIGHBOURS);
  now = PromoStory.start(PROMO_RULES, PROMO_NEIGHBOURS);
  for (const story of [old, now]) {
    story.play(PROMO_EVENTS + PROMO_WORLD + WORLD);
    for (const step of BEFORE) story.migrate(step);
    installWhole4x(story);
  }
  // Production had the notices and the side door guard before this rule reached it.
  now.play(PAYOUT_WORLD);
  now.migrate('_promo_notices_say_what_the_cashier_will_do.sql');
  now.migrate(RULE);
  now.migrate(DOORS);
  now.migrate('_agents_move_their_own_nonpromo_chips_without_cashout.sql');
  now.play(`create or replace function side(l text, a numeric) returns text language plpgsql as $$ begin
      begin
        update club_members set chip_balance = chip_balance - a where user_id = lu(l);
        perform l_led(l, 'player_wallet', lu(l), 'agent_wallet', lu(l), 'club_bank_claim', a);
        set constraints all immediate; set constraints all deferred;
        return 'ALLOWED';
      exception when raise_exception then return 'REFUSED ' || sqlerrm; end; end $$;`);
}, 240_000);
afterAll(() => {
  old?.stop();
  now?.stop();
});

/** Unlocks the whole promo by paying its fees, then adds chips he won with it. */
const finished = (who: string, promo: number, wins = 0) => `
  select l_new('${who}'); select l_promo('${who}',${promo}); select l_fee('${who}',${promo * 4}); select l_settle('${who}');
  ${
    wins
      ? `insert into ca_promo_unlock_receipts(grant_id,step,chips,fees_spent,pool_fees,pool_spent_before)
    select id,'winnings',${wins},0,0,0 from ca_promo_play_through_grants where user_id=lu('${who}') limit 1;
    update club_members set chip_balance=chip_balance+${wins} where user_id=lu('${who}');`
      : ''
  }`;
/** What the cashier writes: the chips leave the wallet, then the request. */
const ask = (s: PromoStory, who: string, chips: number) =>
  s.refusal(`begin; update club_members set chip_balance=chip_balance-${chips} where user_id=lu('${who}');
    insert into cashout_requests(id,club_id,player_id,amount,status,created_at)
      values(gen_random_uuid(),cl(),lu('${who}'),${chips},'pending',clock_timestamp()); commit;`);
const waits = (s: PromoStory, who: string) =>
  s.play(`select payout_opens_at is not null from cashout_requests where player_id=lu('${who}')
    order by created_at desc limit 1;`) === 't';
const cap = (who: string) =>
  now.play(`select cap||'/'||used from fn_ca_promo_cap_state(lu('${who}'));`);
const fund = (who: string, table: string, before: number, chips: number) =>
  now.refusal(
    `select fn_ca_promo_assert_table_funding(cl(),lu('${who}'),lt('${table}'),${before},${chips});`
  );

describe('before the day the Terms name', () => {
  it('nothing changes for anybody', () => {
    inForce(`now()+interval '1 day'`);
    now.play(`${finished('early', 25, 975)} select l_dep('early',25);`);
    expect(ask(now, 'early', 1000)).toBeNull();
    expect(waits(now, 'early')).toBe(false);
    now.play(`select l_new('early2'); select l_promo('early2',100); select l_dep('early2',50);`);
    expect(fund('early2', 'big', 150, 150)).toBeNull();
  });
});

describe('from that day', () => {
  beforeAll(() => inForce(`now()-interval '1 minute'`));

  it('fails on the bodies it replaces: 25 deposited frees a 1,000 run at once', () => {
    old.play(`${finished('a', 25, 975)} select l_dep('a',25);`);
    expect(ask(old, 'a', 1000)).toBeNull();
    expect(waits(old, 'a')).toBe(false);
  });

  it('the promo cashout limit stays below 100 deposited, with his deposits on top', () => {
    now.play(`${finished('a', 25, 975)} select l_dep('a',25);`);
    expect(cap('a')).toBe('275.00/0.00');
    expect(ask(now, 'a', 276)).toContain('cashier_promo_only_max_cap');
    expect(ask(now, 'a', 275)).toBeNull();
    now.play(`${finished('b', 25, 975)} select l_dep('b',99.99);`);
    expect(cap('b')).toBe('349.99/0.00');
  });

  it('100 deposited ends the limit, and the promo money still waits for the owner', () => {
    now.play(`${finished('c', 25, 975)} select l_dep('c',100);`);
    expect(cap('c')).toBe('0.00/0.00');
    expect(ask(now, 'c', 1100)).toBeNull();
    expect(waits(now, 'c')).toBe(true);
  });

  it('his own deposits go out any day, by his agent', () => {
    now.play(`${finished('d', 25, 975)} select l_dep('d',200);`);
    expect(now.play(`select fn_ca_promo_own_cashable(cl(),lu('d'),0);`)).toMatch(/^200(\.00)?$/);
    expect(ask(now, 'd', 200)).toBeNull();
    expect(waits(now, 'd')).toBe(false);
    now.play(`update cashout_requests set status='approved' where player_id=lu('d');`);
    // Taken back once: the rest is promo money.
    expect(ask(now, 'd', 60)).toBeNull();
    expect(waits(now, 'd')).toBe(true);
  });

  it('a stamped request needs the owner even from a depositor', () => {
    now.play(
      `create or replace function fn_club_notice_role(uuid,uuid) returns text language sql as $$select 'agent'$$;`
    );
    expect(
      now.refusal(`update cashout_requests set status='approved' where player_id=lu('c');`)
    ).toContain('Require Club Owner Or Admin Approval');
    now.play(
      `create or replace function fn_club_notice_role(uuid,uuid) returns text language sql as $$select 'owner'$$;`
    );
    expect(
      now.refusal(`update cashout_requests set status='approved' where player_id=lu('c');`)
    ).toContain('This Promo Cashout Can Be Approved From');
  });

  it('paying the promo part out clears it, and a big depositor is never held for a small prize', () => {
    now.play(`${finished('e', 10)} select l_dep('e',5000);`);
    expect(ask(now, 'e', 5000)).toBeNull();
    expect(waits(now, 'e')).toBe(false);
    now.play(`${finished('f', 60)} select l_dep('f',100);
      alter table cashout_requests disable trigger trg_ca_promo_cashout_eligibility_guard;
      insert into cashout_requests(id,club_id,player_id,amount,status,created_at,payout_opens_at)
        values(gen_random_uuid(),cl(),lu('f'),60,'approved',clock_timestamp(),now());
      alter table cashout_requests enable trigger trg_ca_promo_cashout_eligibility_guard;`);
    expect(now.play(`select fn_ca_promo_unlocked_unpaid(cl(),lu('f'));`)).toMatch(/^0(\.00)?$/);
  });
});

describe('every other way out of the wallet', () => {
  const side = (who: string, chips: number) => now.play(`select side('${who}',${chips});`);
  const next = (who: string) =>
    now.play(`select smarter_private.promo_cashout_next_words(cl(),lu('${who}'));`);

  beforeEach(() => inForce(`now()-interval '1 minute'`));

  it.each(['agent', 'super_agent', 'sub_agent'])(
    'moves only the nonpromo cents for %s without a cashout',
    (role) => {
      const who = 'own_' + role;
      now.play(`select l_new('${who}',1); update club_members set role='${role}' where user_id=lu('${who}');
      select l_promo('${who}',25);
      update club_members set chip_balance=chip_balance+1125.13 where user_id=lu('${who}');`);
      expect(
        now.play(`begin;
      create or replace function auth.uid() returns uuid language sql as $$select lu('${who}')$$;
      create or replace function fn_club_bank_role(uuid) returns text language sql as $$select '${role}'::text$$;
      select fn_cashier_recipient_wallet_balances(cl(),array[lu('${who}')])->0->>'agent_transferable';
      rollback;`)
      ).toBe('1125.13');
      expect(side(who, 1125.14)).toContain(
        "25.00 are promo chips that can't be moved to another wallet."
      );
      expect(now.play(`select bal('${who}');`)).toBe('1150.13');
      expect(side(who, 1125.13)).toBe('ALLOWED');
      expect(now.play(`select bal('${who}');`)).toBe('25.00');
      expect(now.play(`select count(*) from cashout_requests where player_id=lu('${who}');`)).toBe(
        '0'
      );
    }
  );

  it('keeps fresh agent funds transferable after losing previously unlocked chips', () => {
    now.play(`${finished('lost', 20)}
      update club_members set role='agent' where user_id=lu('lost');
      select l_buy('lost','small',15); select l_hand('lost','small',15,-15); select l_leave('lost','small');
      select l_dep('lost',10.13,'agent_send','self');`);
    expect(side('lost', 10.14)).toContain('5.00 are promo chips');
    expect(side('lost', 10.13)).toBe('ALLOWED');
    expect(side('lost', 0.01)).toContain('5.00 are promo chips');
  });

  it('changes nothing before the day the Terms name', () => {
    inForce(`now()+interval '1 day'`);
    now.play(`${finished('s0', 25, 975)} select l_dep('s0',100);
      select l_buy('s0','small',20); select l_hand('s0','small',20,0); select l_leave('s0','small');`);
    expect(next('s0')).toContain('You Can Ask For Your Cashout Now.');
    expect(side('s0', 1100)).toBe('ALLOWED');
  });

  it('his own chips leave by any door; the promo money stays for the cashier', () => {
    now.play(`${finished('s1', 25, 975)} select l_dep('s1',200);`);
    expect(side('s1', 200)).toBe('ALLOWED');
    expect(side('s1', 1)).toContain('Through A Cashout Request');
    expect(now.play(`select bal('s1');`)).toMatch(/^1000(\.0+)?$/);
  });

  it('what he won with his own chips is his by any door', () => {
    now.play(`${finished('s2', 20)} select l_dep('s2',200);
      select l_buy('s2','small',200); select l_hand('s2','small',200,300); select l_leave('s2','small');`);
    expect(side('s2', 500)).toBe('ALLOWED');
    expect(side('s2', 20)).toContain('Through A Cashout Request');
  });

  it('his deposit is taken once: by a cashout or by a side door, never both', () => {
    now.play(`${finished('s3', 25, 175)} select l_dep('s3',100);`);
    expect(ask(now, 's3', 100)).toBeNull();
    expect(waits(now, 's3')).toBe(false);
    expect(side('s3', 100)).toContain('Through A Cashout Request');
  });

  it('chips that left by a side door use up the promo cashout limit', () => {
    now.play(`select l_new('s4'); select l_promo('s4',10); select l_dep('s4',50);
      select l_buy('s4','small',20); select l_hand('s4','small',20,0); select l_leave('s4','small');
      update club_members set chip_balance=chip_balance+500 where user_id=lu('s4');`);
    expect(cap('s4')).toBe('150.00/0.00');
    expect(side('s4', 150)).toBe('ALLOWED');
    expect(cap('s4')).toBe('150.00/150.00');
    expect(side('s4', 100)).toContain('Through A Cashout Request');
    expect(ask(now, 's4', 100)).toContain('cashier_promo_only_max_cap');
  });

  it('bought chips taken back unplayed come off his deposits, and never off the limit too', () => {
    now.play(`select l_new('s7'); select l_promo('s7',10); select l_dep('s7',200);`);
    expect(side('s7', 120)).toBe('ALLOWED');
    expect(cap('s7')).toBe('180.00/0.00');
  });

  it('the notice names the 15th to a depositor whose promo money is waiting', () => {
    now.play(`${finished('s5', 25, 75)} select l_dep('s5',100);`);
    expect(next('s5')).toMatch(/It Is Paid From \w+ 15\.$/);
    now.play(`select l_new('s6'); select l_dep('s6',100);`);
    expect(next('s6')).toContain('You Can Ask For Your Cashout Now.');
  });
});

describe('stakes and entries', () => {
  beforeAll(() => {
    inForce(`now()-interval '1 minute'`);
    now.play(`select l_new('g'); select l_promo('g',100); select l_dep('g',200);`);
  });

  it('his own chips play anything; promo chips keep 0.25/0.50', () => {
    expect(fund('g', 'big', 300, 200)).toBeNull();
    expect(fund('g', 'big', 300, 200.01)).toContain('Insufficient Own Chips');
    expect(fund('g', 'small', 300, 300)).toBeNull();
  });

  it('the refusal is one the engine answers without restarting the table', () => {
    const said = fund('g', 'big', 300, 250) ?? '';
    expect(said).toMatch(/ERROR:\s+Insufficient/);
  });

  it('every wallet payment to a cash table goes through that check', () => {
    const body = now.play(
      `select prosrc from pg_proc where oid='public.fn_ca_promo_apply_original_cash_funding(uuid)'::regprocedure;`
    );
    expect(body.indexOf('fn_ca_promo_assert_table_funding')).toBeGreaterThan(0);
    expect(body.indexOf('fn_ca_promo_assert_table_funding')).toBeLessThan(
      body.indexOf('fn_ca_promo_fund_from_balance')
    );
  });

  it('an entry above 50 needs his own chips to cover it', () => {
    const enter = (chips: number, t: string) =>
      now.refusal(`select l_enter('g','${t}',${chips},1);`);
    expect(enter(150, 'e1')).toBeNull();
    expect(enter(60, 'e2')).toContain('Your Own Chips Do Not Cover This Entry');
    expect(enter(50, 'e3')).toBeNull();
  });
});

it('idle winnings go back for a depositor too, 30 days from that day', () => {
  const job = now.play(
    `select prosrc from pg_proc where oid='public.fn_ca_promo_expire_inactive_profits(integer)'::regprocedure;`
  );
  expect(job).toContain(
    's.deposit_keeps_rules_from + make_interval(days => v_days) <= clock_timestamp()'
  );
  const notices = now.play(
    `select prosrc from pg_proc where oid='public.fn_ca_promo_send_rule_notices(integer)'::regprocedure;`
  );
  expect(notices).toContain('s.deposit_keeps_rules_from');
});

it('nobody signed in can call the new rules', () => {
  for (const fn of [
    'fn_ca_promo_is_capped(uuid,uuid)',
    'fn_ca_promo_own_cashable(uuid,uuid,numeric)',
    'fn_ca_promo_unlocked_unpaid(uuid,uuid)',
    'fn_ca_promo_cashout_is_promo(uuid,uuid,numeric,numeric)',
    'fn_ca_promo_assert_table_funding(uuid,uuid,uuid,numeric,numeric)',
  ])
    for (const role of ['anon', 'authenticated'])
      expect(
        now.play(`select has_function_privilege('${role}','public.${fn}','execute');`),
        fn
      ).toBe('f');
});
