/**
 * LAW: PROMO CHIPS UNLOCK A STEP AT A TIME, ONLY FOR FEES REALLY PAID
 * (2026-12-24; from a quarter to 5% on 2026-12-25, for promos of 5 chips and up).
 *
 * WHY IT IS A LAW: the old rule paid nothing until the whole 4x was in (0 of
 * 191 promo-only players got there), counted an entry fee that could still be
 * refunded, called one deposited chip a depositor, looked for promo only in the
 * wallet when limiting stakes, and kept a 600 fee bill on 0.05 of promo.
 *
 * Every case is played through production's own functions on a scratch
 * PostgreSQL. The last one plays random players and checks what must hold after
 * every single step, whatever they do.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PromoStory } from './helpers/promoStory';

const fixture = (name: string) =>
  readFileSync(join(__dirname, 'fixtures/promo-scenarios', name), 'utf8');
const DIR = join(__dirname, '../supabase/migrations');
const migration = (part: string) =>
  readFileSync(join(DIR, readdirSync(DIR).find((f) => f.includes(part))!), 'utf8');
const pick = (sql: string, name: string) =>
  new RegExp(
    `CREATE (?:OR REPLACE )?FUNCTION ${name}\\([\\s\\S]*?AS (\\$\\w*\\$)[\\s\\S]*?\\1;`
  ).exec(sql)![0];
const procedure = (part: string) =>
  /CREATE OR REPLACE PROCEDURE public\.sp_ca_promo_profit_hourly_sweep[\s\S]*?\$procedure\$;/.exec(
    migration(part)
  )![0];
const RULES = [
  '_a_fee_that_paid_for_a_promo_is_never_counted_again_toward_it.sql',
  '_a_promo_unlocks_a_quarter_at_a_time_and_an_entry_fee_counts_.sql',
  '_a_deposit_is_twenty_five_chips_really_bought_and_the_stake_c.sql',
  '_crumbs_close_a_promo_can_be_given_up_and_tiny_prizes_share_a.sql',
  '_staff_see_what_a_cashout_may_pay_and_the_dec_25_terms_accept.sql',
  '_chips_you_bought_say_what_the_promo_still_needs.sql',
];
let s: PromoStory;

beforeAll(() => {
  s = PromoStory.start(RULES, fixture('neighbours.sql') + fixture('staff-card.sql'));
  s.play(fixture('events-story.sql'));
  s.play(
    'CREATE SCHEMA IF NOT EXISTS smarter_private;' +
      pick(
        migration('_promo_deposits_are_asked_for_reloaded'),
        'smarter_private.promo_winnings_play_through'
      ) +
      migration('_promo_notices_name_the_quarters')
  );
  s.migrate('_promo_chips_unlock_five_percent_at_a_time.sql');
}, 240_000);
afterAll(() => s?.stop());

const pay = (who: string, fees: number) =>
  s.play(`select l_fee('${who}',${fees}); select l_settle('${who}');`);

describe('steps', () => {
  it('25 promo frees 1.25 for every 5 in fees, not a cent sooner', () => {
    s.play(`select l_new('a'); select l_promo('a',25);`);
    pay('a', 4.99);
    expect(s.wallet('a')).toMatchObject({ promo: 25, cashable: 0 });
    pay('a', 0.01);
    expect(s.wallet('a')).toMatchObject({ promo: 23.75, cashable: 1.25 });
    pay('a', 20);
    expect(s.wallet('a')).toMatchObject({ promo: 18.75, cashable: 6.25 });
    pay('a', 74.99);
    expect(s.wallet('a')).toMatchObject({ promo: 1.25, cashable: 23.75 });
    pay('a', 0.01);
    expect(s.wallet('a')).toMatchObject({ promo: 0, cashable: 25, owed: 0 });
  });

  it('under 5 chips a promo keeps its quarters; at 5 it moves in steps', () => {
    s.play(
      `select l_new('sm'); select l_promo('sm',4.99); select l_new('lg'); select l_promo('lg',5);`
    );
    pay('sm', 4.98);
    pay('lg', 1);
    expect(s.wallet('sm')).toMatchObject({ promo: 4.99, cashable: 0 });
    expect(s.wallet('lg')).toMatchObject({ promo: 4.75, cashable: 0.25 });
    pay('sm', 0.01);
    expect(s.wallet('sm')).toMatchObject({ promo: 3.75, cashable: 1.24 });
  });

  it('a quarter unlocked before the change counts as five steps, and nothing goes back', () => {
    // As the rule before left it: 100 promo, 130 of 400 paid, one quarter unlocked.
    s.play(`select l_new('old'); select l_promo('old',100); select l_fee('old',130);
      insert into ca_promo_unlock_receipts(grant_id,step,chips,fees_spent,pool_fees,pool_spent_before)
        select id,'quarter_1',25,100,130,0 from ca_promo_play_through_grants where user_id=lu('old');
      with f as (update ca_promo_principal_custody set amount=amount-25
        where grant_id=(select id from ca_promo_play_through_grants where user_id=lu('old')) returning grant_id)
      update ca_promo_play_through_grants set remaining=remaining-25 where id in (select grant_id from f);`);
    s.play(`select l_settle('old');`);
    expect(s.wallet('old')).toMatchObject({ promo: 70, cashable: 30 });
    expect(
      s.play(`select string_agg(step||' '||round(chips,2)||' '||round(fees_spent,2),',' order by unlocked_at)
        from ca_promo_unlock_receipts u join ca_promo_play_through_grants g on g.id=u.grant_id where g.user_id=lu('old');`)
    ).toBe('quarter_1 25.00 100.00,step_6 5.00 20.00');
    pay('old', 270);
    expect(s.wallet('old')).toMatchObject({ promo: 0, cashable: 100, owed: 0 });
  });

  it('the wallet names the very next step, and says it in the new promo notice', () => {
    s.play(
      `select l_new('nx'); select l_promo('nx',25); select l_fee('nx',7); select l_settle('nx');`
    );
    const next = JSON.parse(s.play(`select fn_ca_promo_play_through_summary(cl(),lu('nx'));`));
    expect(next).toMatchObject({ next_unlock_fees: 3, next_unlock_chips: 1.25, unlock_steps: 20 });
    const words = (amount: number) =>
      s.play(`select l_new('w${amount}'); select l_promo('w${amount}',${amount});
        select smarter_private.promo_rule_words('received',cl(),lu('w${amount}'),
          array(select id from ca_promo_play_through_grants where user_id=lu('w${amount}')),null,${amount},${amount * 4});`);
    expect(words(25)).toContain('Every 5 In Fees Unlocks 1.25.');
    expect(words(4)).toContain('Every 4 In Fees Unlocks 1.');
  });

  it('he hears of the first step and of each quarter reached, never of every step', () => {
    s.play(`select l_new('nt'); select l_promo('nt',100);`);
    for (let i = 0; i < 19; i += 1) pay('nt', 20);
    expect(
      s.play(`select string_agg(split_part(message,' ',1),',' order by ctid) from notifications
        where user_id=lu('nt') and title='Free Chips Unlocked';`)
    ).toBe('5,25,50,75');
  });

  it('is never called due for a step it cannot free, so the sweep does not circle', () => {
    s.play(
      `select l_new('du'); select l_promo('du',100); select l_enter('du','evdu',100,10); select l_fee('du',60); select l_settle('du');`
    );
    expect(s.play(`select fn_ca_promo_unlock_is_due(cl(),lu('du'),true);`)).toBe('f');
    expect(
      s.play(`select count(*) from ca_promo_unlock_receipts u join ca_promo_play_through_grants g
      on g.id=u.grant_id where g.user_id=lu('du');`)
    ).toBe('0');
  });

  it('a new promo never re-locks an old one: 399 of 400 paid, then 25 more promo', () => {
    s.play(`select l_new('b'); select l_promo('b',100);`);
    pay('b', 399);
    expect(s.wallet('b')).toMatchObject({ promo: 5, cashable: 95 });
    s.play(`select l_promo('b',25);`);
    expect(s.wallet('b')).toMatchObject({ promo: 30, cashable: 95 });
    pay('b', 1);
    expect(s.wallet('b')).toMatchObject({ promo: 25, cashable: 100 });
  });

  it('frees chips that are sitting at a table', () => {
    s.play(`select l_new('c'); select l_promo('c',100); select l_buy('c','small',100);`);
    pay('c', 100);
    s.play(`select l_leave('c','small');`);
    expect(s.wallet('c')).toMatchObject({ promo: 75, cashable: 25 });
  });

  it('no writer can unlock without fees behind it', () => {
    s.play(`select l_new('d'); select l_promo('d',10);`);
    const grant = `(select id from ca_promo_play_through_grants where user_id=lu('d'))`;
    expect(
      s.refusal(
        `update ca_promo_play_through_grants set closed_at=now(),close_reason='met',remaining=0 where id=${grant};`
      )
    ).toContain('promo_unlock_without_paid_fees');
    expect(
      s.refusal(`update ca_promo_profit_gates set unlocked_at=now() where grant_id=${grant};`)
    ).toContain('promo_winnings_unlock_without_paid_fees');
    expect(
      s.refusal(
        `insert into ca_promo_unlock_receipts(grant_id,step,chips,fees_spent,pool_fees,pool_spent_before) values(${grant},'final',10,40,60,30);`
      )
    ).toContain('ca_promo_unlock_is_paid_for');
  });

  it('the ten-minute sweep pays steps, whole promos and winnings on its own', () => {
    s.play(`select l_new('e'); select l_promo('e',20); select l_fee('e',45);
      select l_new('f'); select l_promo('f',20); select l_buy('f','small',20);
      select l_hand('f','small',5,5); select l_leave('f','small'); select l_fee('f',200);`);
    s.play(`call sp_ca_promo_profit_hourly_sweep(15);`);
    expect(s.wallet('e')).toMatchObject({ promo: 9, cashable: 11 });
    expect(s.wallet('f')).toMatchObject({ promo: 0, wins: 0, cashable: 25 });
    expect(
      s.play(`select count(*) from ca_promo_profit_sweep_state where last_error is not null;`)
    ).toBe('0');
  });

  it('the daily report counts the steps unlocked that day', () => {
    const unlocked = () =>
      Number(
        s.play(`select coalesce(sum((c->>'unlocked')::numeric),0)
        from jsonb_array_elements(fn_ca_promo_daily_digest()->'clubs') c;`)
      );
    const before = unlocked();
    s.play(`update ca_promo_unlock_receipts set unlocked_at=unlocked_at-interval '1 day'
      where step='step_11' and grant_id=(select id from ca_promo_play_through_grants where user_id=lu('e'));`);
    expect(unlocked() - before).toBe(11);
  });
});

describe('tournaments', () => {
  it('registering and unregistering unlocks nothing', () => {
    s.play(`select l_new('t1'); select l_promo('t1',100); select l_dep('t1',1000);
      select l_enter('t1','ev1',1000,100); select l_settle('t1');`);
    expect(s.wallet('t1')).toMatchObject({ promo: 100, paid: 0 });
    s.play(`select l_refund('t1','ev1'); select l_settle('t1');`);
    expect(s.wallet('t1')).toMatchObject({ wallet: 1100, promo: 100, cashable: 1000 });
  });

  it('the entry fee counts once the event starts', () => {
    s.play(`select l_new('t2'); select l_promo('t2',100); select l_enter('t2','ev2',50,5);`);
    pay('t2', 95);
    expect(s.wallet('t2')).toMatchObject({ paid: 95, promo: 31, cashable: 19 });
    s.play(`select l_start('ev2'); select l_settle('t2');`);
    expect(s.wallet('t2')).toMatchObject({ paid: 100, cashable: 23.75 });
    s.play(`select l_bust('t2','ev2');`);
    expect(s.wallet('t2')).toMatchObject({ promo: 26.25, cashable: 23.75 });
  });

  it('a cancelled event gives the promo back locked and keeps what was unlocked', () => {
    s.play(`select l_new('t3'); select l_promo('t3',100); select l_enter('t3','ev3',60,6);`);
    pay('t3', 200);
    expect(s.wallet('t3')).toMatchObject({ wallet: 40, cashable: 40 });
    s.play(`select l_refund('t3','ev3');`);
    expect(s.wallet('t3')).toMatchObject({ wallet: 100, promo: 60, cashable: 40 });
  });
});

describe('who counts as a depositor', () => {
  it('needs 25 chips really bought, and a sale taken back unplayed is no deposit', () => {
    s.play(`select l_new('p'); select l_promo('p',50); select l_dep('p',24.99);`);
    expect(s.wallet('p').promoOnly).toBe(true);
    s.play(`select l_dep('p',0.01);`);
    expect(s.wallet('p').promoOnly).toBe(false);
    s.play(`select l_led('p','player_wallet',lu('p'),'club_treasury',cl(),'club_bank_claim',25);`);
    expect(s.wallet('p').promoOnly).toBe(true);
  });

  it('own commission moved to the player wallet is not a deposit', () => {
    s.play(`select l_new('q'); select l_promo('q',50); select l_dep('q',500,'agent_send','self');`);
    expect(s.wallet('q').promoOnly).toBe(true);
  });

  it('a depositor whose winnings are claimed after play stays a depositor', () => {
    s.play(`select l_new('r'); select l_promo('r',50); select l_dep('r',100);
      select l_buy('r','small',100); select l_hand('r','small',50,50); select l_leave('r','small');
      select l_led('r','player_wallet',lu('r'),'club_treasury',cl(),'club_bank_claim',150);`);
    expect(s.wallet('r').promoOnly).toBe(false);
  });

  it('promo already on one table still limits the stakes of the next', () => {
    s.play(
      `select l_new('v'); select l_promo('v',50); select l_dep('v',10); select l_buy('v','small',60);`
    );
    expect(s.refusal(`select fn_ca_promo_assert_stake_cap(cl(),lu('v'),lt('big'));`)).toContain(
      'Promo-Only Accounts Are Limited'
    );
  });
});

describe('leftovers, giving up, tiny prizes', () => {
  it('a promo lost down to half a chip goes back; an untouched small one and a paid one stay', () => {
    s.play(`select l_new('w'); select l_promo('w',50); select l_buy('w','small',50);
      select l_hand('w','small',49.5,-49.5); select l_leave('w','small');
      select l_new('x'); select l_promo('x',0.9);
      select l_older(2); select fn_ca_promo_expire_principal(100);`);
    expect(s.wallet('w')).toMatchObject({ wallet: 0, owed: 0 });
    expect(s.wallet('x')).toMatchObject({ promo: 0.9 });
  });

  it('giving up returns only what is locked, and never while it is in play', () => {
    const giveUp = (who: string) =>
      `select set_config('lab.me',lu('${who}')::text,false); select fn_ca_give_up_promo(cl());`;
    s.play(`select l_new('y'); select l_promo('y',100); select l_dep('y',20);`);
    pay('y', 100);
    s.play(giveUp('y'));
    expect(s.wallet('y')).toMatchObject({ wallet: 45, promo: 0, cashable: 45, owed: 0 });
    s.play(`select l_new('y2'); select l_promo('y2',100); select l_buy('y2','small',50);`);
    expect(s.refusal(giveUp('y2'))).toContain('Leave Your Games First');
  });

  it('prizes under one chip share one promo a day; one chip or more stands alone', () => {
    s.play(`select l_new('z'); select l_prize('z',0.2,'wheel_prize') from generate_series(1,5);
      select l_prize('z',0.4,'crash_prize'); select l_prize('z',1,'wheel_prize');`);
    expect(
      s.play(
        `select string_agg(round(amount,2)::text,',' order by amount) from ca_promo_play_through_grants where user_id=lu('z');`
      )
    ).toBe('1.00,1.40');
    expect(s.play(`select fn_ca_promo_untracked_leak_check()->>'leak_count';`)).toBe('0');
  });
});

describe('the sweep', () => {
  it('checks a player even when building its list takes longer than its time limit', () => {
    s.play(`select l_new('sw'); select l_promo('sw',100); select l_settle('sw');
      select fn_ca_promo_fee_state_refresh(cl(),lu('sw')); select l_fee('sw',100);`);
    // 5 seconds is the shortest limit the sweep accepts.
    s.play(`alter function fn_ca_promo_fee_state_signature(uuid,uuid) rename to l_real_signature;
      create function fn_ca_promo_fee_state_signature(c uuid, u uuid) returns text language sql volatile as
      $$select case when u=lu('sw') then pg_sleep(5.2)::text end||l_real_signature(c,u)$$;`);
    const swept = () =>
      s.play(`select count(*) from ca_promo_profit_sweep_state where user_id=lu('sw');`);
    s.play(`delete from ca_promo_profit_sweep_state;`);
    s.play(procedure('_a_promo_unlocks_a_quarter_at_a_time'));
    s.play('call sp_ca_promo_profit_hourly_sweep(5);');
    expect(s.play('select count(*) from ca_promo_profit_sweep_state;')).toBe('0');
    s.play(procedure('_the_promo_sweep_clock_starts_at_the_first_player'));
    s.play('call sp_ca_promo_profit_hourly_sweep(5);');
    expect(swept()).toBe('1');
    s.play(`drop function fn_ca_promo_fee_state_signature(uuid,uuid);
      alter function l_real_signature(uuid,uuid) rename to fn_ca_promo_fee_state_signature;`);
  }, 60_000);
});

describe('a Plinko game of small balls', () => {
  it('is one promo for the day and one notice for the whole game', () => {
    const game = '00000000-0000-0000-0000-0000000000a1';
    s.play(`select l_new('pk');
      insert into wheel_plinko_sessions(award_id,user_id,club_id,complete) values('${game}',lu('pk'),cl(),true);`);
    for (const [ball, amount] of [0.2, 0.4, 0.4, 3].entries())
      s.play(`update club_members set chip_balance=chip_balance+${amount} where user_id=lu('pk');
        insert into chip_ledger(id,from_type,from_entity_id,to_type,to_entity_id,category,amount,club_id,performed_by,status,created_at,idempotency_key)
        values(gen_random_uuid(),'promo_wallet',cl(),'player_wallet',lu('pk'),'plinko_prize',${amount},cl(),lu('pk'),'posted',clock_timestamp(),'plinko-drop:${game}:${ball + 1}');`);
    expect(
      s.play(
        `select string_agg(round(amount,2)::text,',' order by amount) from ca_promo_play_through_grants where user_id=lu('pk');`
      )
    ).toBe('1.00,3.00');
    expect(s.play(`select fn_ca_promo_plinko_notice('${game}','received');`)).toBe('t');
    expect(
      s.play(
        `select message from notifications where user_id=lu('pk') and data->>'plinko_award_id'='${game}';`
      )
    ).toBe(
      'You Got 4 Free Chips From Plinko. Every 4 In Fees Unlocks 1. Pay 16 In Fees To Cash Them All Out, Then 2x In Fees On What You Win With Them.'
    );
    expect(s.play(`select fn_ca_promo_plinko_notice('${game}','received');`)).toBe('f');
  });
});

describe('the staff card and the Terms', () => {
  it('shows staff the rules a cashout is held to, and shows nobody else anything', () => {
    s.play(
      `select l_new('boss'); select l_new('card',3); select l_promo('card',100); select l_dep('card',20);`
    );
    pay('card', 100);
    const read = (who: string) =>
      JSON.parse(
        s.play(`begin; set local lab.me='${s.play(`select lu('${who}');`)}';
          select fn_cashier_player_cashout_verification(cl(),lu('card')); commit;`)
      );
    const card = read('boss');
    expect(card).toMatchObject({
      ok: true,
      cashable: 45,
      locked: 75,
      net_deposits: 20,
      cashouts_paid_count: 0,
      promo_cap_remaining: 1000,
    });
    expect(Date.parse(card.cashout_opens_at)).toBeGreaterThan(Date.now() + 10 * 86_400_000);
    expect(read('card')).toMatchObject({ ok: false, reason: 'not_authorized' });
  });

  it('takes the new Terms and the last ones, never an older one over a newer', () => {
    const accept = (revision: string) =>
      `select fn_ca_accept_terms_revision(lu('boss'),'${revision}');`;
    s.play(accept('2026-12-24-8dec828dc0465029'));
    s.play(accept('2026-12-25-b78e4875a8dde5a0'));
    expect(s.refusal(accept('2026-12-24-8dec828dc0465029'))).toContain(
      'current_terms_revision_required'
    );
    expect(s.refusal(accept('2026-12-25-0000000000000000'))).toContain(
      'current_terms_revision_required'
    );
    expect(
      s.refusal(`set lab.role='authenticated'; ${accept('2026-12-25-b78e4875a8dde5a0')}`)
    ).toContain('terms_acceptance_service_role_required');
  });
});

describe('what the player is told', () => {
  const told = (who: string) =>
    s.play(
      `select title||': '||message from notifications where user_id=lu('${who}') order by ctid;`
    );

  it('that bought chips are his and go first, and what the promo still needs', () => {
    s.play(`select l_new('msg'); select l_promo('msg',150);
      select l_dep('msg',20);`);
    expect(told('msg').split('\n')).toEqual([
      '20 Chips Added: Your 20 Is Yours And Gets Used First. Your 150 Promo Still Needs 600 In Fees.',
    ]);
  });

  it('nothing about a promo to someone who has none, or for his own transfer', () => {
    s.play(`select l_new('msg2'); select l_dep('msg2',20);
      select l_new('msg3'); select l_promo('msg3',10); select l_dep('msg3',20,'agent_send','self');`);
    expect(told('msg2')).toBe('');
    expect(told('msg3')).not.toContain('Chips Added');
  });
});

describe('whatever players do', () => {
  it('fees are spent once, chips are never freed twice, nobody holds less than is locked', () => {
    let seed = 20261224;
    const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    const chips = (max: number) => (rnd() * rnd() * max + 0.01).toFixed(2);
    for (let p = 0; p < 12; p += 1) {
      const who = `rnd${p}`;
      let script = `select l_new('${who}');`;
      let seated = false;
      for (let i = 0; i < 40; i += 1) {
        const r = rnd();
        if (r < 0.2) script += `select l_promo('${who}',${chips(60)});`;
        else if (r < 0.26) script += `select l_dep('${who}',${chips(40)});`;
        else if (r < 0.4 && !seated) {
          script += `select l_buy('${who}','small',greatest(1,trunc(bal('${who}')*${rnd().toFixed(2)},2))) where bal('${who}')>=1;`;
          script += `select l_promo('${who}',2);select l_buy('${who}','small',1) where not exists(select 1 from table_seats where user_id=lu('${who}') and left_at is null);`;
          seated = true;
        } else if (r < 0.7 && seated) {
          const stack = `(select stack from table_seats where user_id=lu('${who}') and left_at is null)`;
          const bet = `trunc(${stack}*${(rnd() * 0.9).toFixed(2)},2)`;
          script += `select l_hand('${who}','small',${bet},${rnd() < 0.5 ? bet : `-${bet}`}) where ${bet}>0;`;
        } else if (r < 0.78 && seated) {
          script += `select l_leave('${who}','small');`;
          seated = false;
        } else script += `select l_fee('${who}',${chips(120)});select l_settle('${who}');`;
      }
      s.play(script);
      expect(
        s.play(`select coalesce((select sum(u.fees_spent) from ca_promo_unlock_receipts u
            join ca_promo_play_through_grants g on g.id=u.grant_id where g.user_id=lu('${who}')),0)
            <= coalesce((select sum(credit) from lab_fees where usr=lu('${who}')),0)
          and not exists(select 1 from ca_promo_unlock_receipts u join ca_promo_play_through_grants g on g.id=u.grant_id
            where g.user_id=lu('${who}') group by g.id,g.amount having sum(chips) filter(where step<>'winnings')>g.amount)
          and bal('${who}')>=fn_ca_promo_restricted_at(cl(),lu('${who}'),'player_wallet',lu('${who}'));`),
        who
      ).toBe('t');
    }
  }, 120_000);
});

describe('every unlock is counted again from the raw fees', () => {
  const recount = () => JSON.parse(s.play(`select fn_ca_promo_recount_unlocks(500);`));
  const incidents = () => s.play(`select count(*) from lab_incidents;`);

  beforeAll(() => {
    // The lab keeps its cash fees in one table; production keeps them here.
    // The store's own rules on what it accepts (ca_drift_incidents, read 2026-12-25),
    // and its own answer to a row it refuses: NULL, no error. A stand-in that took
    // anything let an alert ship that production refused.
    s.play(`create table lab_incidents(source text,dedupe_key text,short numeric,member uuid,
        layer text check (layer in ('ledger','projection','cache','reporting','settlement','unknown')),
        severity text check (severity in ('critical','warning','info')), refuse boolean check (refuse is not true));
      create table lab_store(refuses boolean); insert into lab_store values(false);
      create or replace function fn_ca_raise_drift_incident(p_source text,p_classification text,p_severity text,p_dedupe_key text,
        p_discrepancy numeric default null,p_expected numeric default null,p_actual numeric default null,p_layer text default null,
        p_entity_type text default null,p_entity_id uuid default null,p_club_id uuid default null,p_suspected_cause text default null,
        p_metadata jsonb default null) returns uuid language plpgsql as $$begin
          insert into lab_incidents select p_source,p_dedupe_key,p_discrepancy,p_entity_id,p_layer,p_severity,refuses from lab_store;
          return gen_random_uuid(); exception when others then return null; end$$;
      truncate rake_attributions;`);
    s.migrate('_every_promo_unlock_is_counted_again_from_the_raw_fees.sql');
    s.migrate('_a_promo_recount_alert_reaches_the_store_and_never_on_a_false.sql');
    s.play(`create or replace function l_paid(l text,a numeric,seen numeric default null) returns void language sql as $$
      select l_fee(l,a);
      insert into rake_attributions(player_id,club_id,rake_amount,created_at)
        values(lu(l),cl(),coalesce(seen,a),clock_timestamp()); $$;`);
  });

  it('agrees with honest unlocks: quarters, whole promos, winnings and a started event', () => {
    s.play(`select l_new('rc1'); select l_promo('rc1',100); select l_paid('rc1',130); select l_settle('rc1');
      select l_promo('rc1',20); select l_paid('rc1',400); select l_settle('rc1');
      select l_new('rc2'); select l_promo('rc2',20); select l_buy('rc2','small',20); select l_hand('rc2','small',5,5);
      select l_leave('rc2','small'); select l_paid('rc2',200); select l_settle('rc2');
      select l_new('rc3'); select l_promo('rc3',100); select l_enter('rc3','evrc',50,5); select l_start('evrc');
      select l_paid('rc3',95); select l_settle('rc3');`);
    expect(
      s.play(
        `select count(*) from ca_promo_unlock_receipts where pool_from is not null and recounted_at is null;`
      )
    ).not.toBe('0');
    expect(recount()).toEqual({ checked: 3, short: 0 });
    expect(incidents()).toBe('0');
    expect(
      s.play(
        `select count(*) from ca_promo_unlock_receipts where pool_from is not null and recounted_at is null;`
      )
    ).toBe('0');
    expect(recount()).toEqual({ checked: 0, short: 0 });
  });

  it('catches the unlock code counting a fee twice, once per account', () => {
    s.play(
      `select l_new('rc4'); select l_promo('rc4',100); select l_paid('rc4',200,100); select l_settle('rc4');`
    );
    expect(s.wallet('rc4')).toMatchObject({ cashable: 50 });
    expect(recount()).toEqual({ checked: 1, short: 1 });
    expect(
      s.play(`select source||' '||round(short,2) from lab_incidents where member=lu('rc4');`)
    ).toBe('promo_job:unlock_recount 100.00');
  });

  it('one unlock run that closes an old and a new promo is one period, not a shortfall', () => {
    s.play(`select l_new('rc7'); select l_promo('rc7',1); select l_paid('rc7',0.5); select l_promo('rc7',0.5);
      select l_paid('rc7',8.59);`);
    s.play(`call sp_ca_promo_profit_hourly_sweep(15);`);
    expect(
      s.play(`select count(*)||' '||count(distinct pool_from) from ca_promo_unlock_receipts u
        join ca_promo_play_through_grants g on g.id=u.grant_id where g.user_id=lu('rc7') and u.pool_fees=9.09;`)
    ).toMatch(/^[3-9] 1$/);
    expect(recount()).toEqual({ checked: 1, short: 0 });
  });

  it('a shortfall the store will not take stops the step and is counted again', () => {
    s.play(`select l_new('rc8'); select l_promo('rc8',100); select l_paid('rc8',200,100); select l_settle('rc8');
      update lab_store set refuses=true;`);
    expect(s.refusal(`select fn_ca_promo_recount_unlocks(500);`)).toContain(
      'promo_unlock_shortfall_not_filed'
    );
    s.play(`update lab_store set refuses=false;`);
    expect(recount()).toEqual({ checked: 1, short: 1 });
  });

  it('a writer cannot choose the period or mark its own work as checked', () => {
    s.play(`select l_new('rc5'); select l_promo('rc5',10);
      insert into ca_promo_unlock_receipts(grant_id,step,chips,fees_spent,pool_fees,pool_spent_before,pool_from,recounted_at)
        select id,'quarter_1',2.5,10,10,0,'2020-01-01',now() from ca_promo_play_through_grants where user_id=lu('rc5');`);
    expect(
      s.play(`select (pool_from>now()-interval '1 day')::text||(recounted_at is null)::text from ca_promo_unlock_receipts u
        join ca_promo_play_through_grants g on g.id=u.grant_id where g.user_id=lu('rc5');`)
    ).toBe('truetrue');
    expect(recount()).toEqual({ checked: 1, short: 1 });
  });

  it('runs in the hourly promo audit', () => {
    s.play(
      `select l_new('rc6'); select l_promo('rc6',100); select l_paid('rc6',100); select l_settle('rc6');`
    );
    expect(
      JSON.parse(s.play(`select fn_ca_promo_run_scheduled_leak_audit(2)->'unlock_recount';`))
    ).toEqual({ checked: 1, short: 0 });
  });
});
