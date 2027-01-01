/**
 * LAW: PROMO CHIPS ARE CASHED OUT AT THE WHOLE 4X, WINNINGS AT 2X, ONLY FOR FEES
 * REALLY PAID (2026-12-24; one piece since 2026-12-25).
 *
 * Dan, 2026-12-25: "REMOVE ANYTHING AND EVERYTHING RELATED TO A 5% RULE AND MAKE
 * SURE THAT WE ARE STRICTLY USING THE 4X AND 2X PROFIT RULES, WITH THE 14 DAY
 * WAITING PERIOD". No part of a promo is ever freed early.
 *
 * WHY IT IS A LAW: the old rules counted an entry fee that could still be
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
import { newestFunctionText } from './helpers/newestFunctionText';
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
  // A player the 5% rule had already freed 30 of 100 chips for.
  s.play(
    `select l_new('old'); select l_promo('old',100); select l_fee('old',130); select l_settle('old');`
  );
  // It happened while that rule was in force: the next file admits a part-unlock only
  // before December 27, 2026, and from that midnight on "now" was too late for it.
  s.play(
    `set session_replication_role = replica;
     update public.ca_promo_unlock_receipts set unlocked_at = '2026-12-26 12:00:00-06'
      where step not in ('final', 'winnings');`
  );
  s.migrate('_promo_chips_cash_out_at_4x_in_one_piece.sql');
}, 240_000);
afterAll(() => s?.stop());

const pay = (who: string, fees: number) =>
  s.play(`select l_fee('${who}',${fees}); select l_settle('${who}');`);

describe('the whole 4x, in one piece', () => {
  it('25 promo can all be cashed out at 100 in fees, and none of it a cent sooner', () => {
    s.play(`select l_new('a'); select l_promo('a',25);`);
    expect(s.wallet('a')).toMatchObject({ wallet: 25, promo: 25, cashable: 0 });
    for (const fees of [5, 20, 25, 49.99]) {
      pay('a', fees);
      expect(s.wallet('a')).toMatchObject({ promo: 25, cashable: 0 });
    }
    pay('a', 0.01);
    expect(s.wallet('a')).toMatchObject({ promo: 0, cashable: 25, owed: 0 });
  });

  it('a small prize follows the same rule', () => {
    s.play(`select l_new('sm'); select l_promo('sm',1);`);
    pay('sm', 3.99);
    expect(s.wallet('sm')).toMatchObject({ promo: 1, cashable: 0 });
    pay('sm', 0.01);
    expect(s.wallet('sm')).toMatchObject({ promo: 0, cashable: 1 });
  });

  it('what a step already freed stays free, and its fees still count toward the 4x', () => {
    // As the 5% rule left it: 100 promo, 130 of 400 paid, 30 chips freed for 120.
    expect(s.wallet('old')).toMatchObject({ promo: 70, cashable: 30 });
    pay('old', 269.99);
    expect(s.wallet('old')).toMatchObject({ promo: 70, cashable: 30 });
    pay('old', 0.01);
    expect(s.wallet('old')).toMatchObject({ promo: 0, cashable: 100, owed: 0 });
  });

  it('nothing in the database can unlock a part of a promo again', () => {
    expect(
      s.play(
        `select count(*) from pg_proc where proname in ('fn_ca_promo_unlock_parts','fn_ca_promo_unlock_progress');`
      )
    ).toBe('0');
    s.play(`select l_new('no'); select l_promo('no',100); select l_fee('no',400);`);
    for (const step of ['step_1', 'quarter_1'])
      expect(
        s.refusal(`insert into ca_promo_unlock_receipts(grant_id,step,chips,fees_spent,pool_fees,pool_spent_before,unlocked_at)
          select id,'${step}',5,20,400,0,'2026-12-27 06:00Z' from ca_promo_play_through_grants where user_id=lu('no');`)
      ).toContain('ca_promo_unlock_receipts_step_check');
  });

  it('the wallet and the new promo notice name the whole 4x', () => {
    s.play(
      `select l_new('nx'); select l_promo('nx',25); select l_fee('nx',7); select l_settle('nx');`
    );
    const next = JSON.parse(s.play(`select fn_ca_promo_play_through_summary(cl(),lu('nx'));`));
    expect(next).toMatchObject({ next_unlock_fees: 93, next_unlock_chips: 25, fee_remaining: 93 });
    expect(next).not.toHaveProperty('unlock_steps');
    expect(next).not.toHaveProperty('unlocked_so_far');
    expect(
      s.play(`select smarter_private.promo_rule_words('received',cl(),lu('nx'),
          array(select id from ca_promo_play_through_grants where user_id=lu('nx')),null,25,100);`)
    ).toBe(
      'You Got 25 Free Chips. Play With All Of Them Right Away. Pay 100 In Fees To Cash Them All Out, Then 2x In Fees On What You Win With Them.'
    );
  });

  it('is never called due before the whole 4x is paid, so the sweep does not circle', () => {
    s.play(`select l_new('du'); select l_promo('du',100); select l_fee('du',399);`);
    expect(s.play(`select fn_ca_promo_unlock_is_due(cl(),lu('du'),true);`)).toBe('f');
    s.play(`select l_fee('du',1);`);
    expect(s.play(`select fn_ca_promo_unlock_is_due(cl(),lu('du'),true);`)).toBe('t');
  });

  it('each promo has its own 4x, oldest first', () => {
    s.play(`select l_new('b'); select l_promo('b',100);`);
    pay('b', 399);
    s.play(`select l_promo('b',25);`);
    expect(s.wallet('b')).toMatchObject({ promo: 125, cashable: 0 });
    pay('b', 1);
    expect(s.wallet('b')).toMatchObject({ promo: 25, cashable: 100 });
  });

  it('frees chips that are sitting at a table', () => {
    s.play(`select l_new('c'); select l_promo('c',100); select l_buy('c','small',100);`);
    pay('c', 400);
    s.play(`select l_leave('c','small');`);
    expect(s.wallet('c')).toMatchObject({ promo: 0, cashable: 100 });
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

  it('the ten-minute sweep pays whole promos and winnings on its own, and no part of one', () => {
    s.play(`select l_new('e'); select l_promo('e',20); select l_fee('e',79.99);
      select l_new('g'); select l_promo('g',20); select l_fee('g',80);
      select l_new('f'); select l_promo('f',20); select l_buy('f','small',20);
      select l_hand('f','small',5,5); select l_leave('f','small'); select l_fee('f',200);`);
    s.play(`call sp_ca_promo_profit_hourly_sweep(15);`);
    expect(s.wallet('e')).toMatchObject({ promo: 20, cashable: 0 });
    expect(s.wallet('g')).toMatchObject({ promo: 0, cashable: 20 });
    expect(s.wallet('f')).toMatchObject({ promo: 0, wins: 0, cashable: 25 });
    expect(
      s.play(`select count(*) from ca_promo_profit_sweep_state where last_error is not null;`)
    ).toBe('0');
  });

  it('the daily report still counts the steps that were freed before the change', () => {
    // The report refuses a day more than a year old, and a part-unlock cannot be dated after
    // December 26, 2026. So the report is asked as it was on December 28, 2026.
    s.play(`do $$ declare body text := pg_get_functiondef('public.fn_ca_promo_daily_digest(date)'::regprocedure);
      begin
        if position('clock_timestamp()' in body) = 0 then raise exception 'the report no longer reads this clock'; end if;
        execute replace(body, 'clock_timestamp()', '(timestamptz ''2026-12-28 12:00:00-06'')');
      end $$;`);
    const unlocked = (day: string) =>
      Number(
        s.play(`select coalesce(sum((c->>'unlocked')::numeric),0)
        from jsonb_array_elements(fn_ca_promo_daily_digest('${day}')->'clubs') c;`)
      );
    expect(unlocked('2026-12-25')).toBe(0);
    expect(unlocked('2026-12-26')).toBe(30);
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
    pay('t2', 395);
    expect(s.wallet('t2')).toMatchObject({ paid: 395, promo: 50, cashable: 0 });
    s.play(`select l_start('ev2'); select l_settle('t2');`);
    expect(s.wallet('t2')).toMatchObject({ promo: 0, cashable: 50, owed: 0 });
    s.play(`select l_bust('t2','ev2');`);
    expect(s.wallet('t2')).toMatchObject({ wallet: 50, cashable: 50 });
  });

  it('a cancelled event gives the promo back, still held to its 4x', () => {
    s.play(`select l_new('t3'); select l_promo('t3',100); select l_enter('t3','ev3',60,6);`);
    pay('t3', 200);
    expect(s.wallet('t3')).toMatchObject({ wallet: 40, cashable: 0 });
    s.play(`select l_refund('t3','ev3');`);
    expect(s.wallet('t3')).toMatchObject({ wallet: 100, promo: 100, cashable: 0 });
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
    expect(s.wallet('y')).toMatchObject({ wallet: 20, promo: 0, cashable: 20, owed: 0 });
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
      'You Got 4 Free Chips From Plinko. Play With All Of Them Right Away. Pay 16 In Fees To Cash Them All Out, Then 2x In Fees On What You Win With Them.'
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
      cashable: 20,
      locked: 100,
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
    s.play(accept('2026-12-26-c88157f0fe748ea6'));
    expect(s.refusal(accept('2026-12-25-b78e4875a8dde5a0'))).toContain(
      'current_terms_revision_required'
    );
    expect(s.refusal(accept('2026-12-24-8dec828dc0465029'))).toContain(
      'current_terms_revision_required'
    );
    expect(s.refusal(accept('2026-12-25-0000000000000000'))).toContain(
      'current_terms_revision_required'
    );
    expect(
      s.refusal(`set lab.role='authenticated'; ${accept('2026-12-26-c88157f0fe748ea6')}`)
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
        severity text check (severity in ('critical','warning','info')), refuse boolean check (refuse is not true),
        classification text, metadata jsonb);
      create table lab_store(refuses boolean); insert into lab_store values(false);
      create or replace function fn_ca_raise_drift_incident(p_source text,p_classification text,p_severity text,p_dedupe_key text,
        p_discrepancy numeric default null,p_expected numeric default null,p_actual numeric default null,p_layer text default null,
        p_entity_type text default null,p_entity_id uuid default null,p_club_id uuid default null,p_suspected_cause text default null,
        p_metadata jsonb default null) returns uuid language plpgsql as $$begin
          insert into lab_incidents select p_source,p_dedupe_key,p_discrepancy,p_entity_id,p_layer,p_severity,refuses,p_classification,p_metadata from lab_store;
          return gen_random_uuid(); exception when others then return null; end$$;
      truncate rake_attributions;`);
    s.migrate('_every_promo_unlock_is_counted_again_from_the_raw_fees.sql');
    s.migrate('_a_promo_recount_alert_reaches_the_store_and_never_on_a_false.sql');
    s.play(`alter table tournaments add column if not exists variant text;
      create table ca_drift_incidents(id uuid default gen_random_uuid(),entity_id uuid,metadata jsonb,source text,classification text,status text,occurrences int,
      expected_amount numeric,actual_amount numeric,discrepancy_amount numeric,resolved_at timestamptz,closure_basis text,auto_repair_status text,root_cause text,correction_ref text,resolution text);`);
    s.migrate('_promo_unlock_recount_includes_embedded_tournament_rake.sql');
    s.play(
      `create function fn_ca_declare_guard_redefinition(text,text) returns text language sql as 'select $1';`
    );
    s.migrate('_a_promo_recount_rule_gap_is_not_a_money_loss.sql');
    s.migrate('_the_promo_recount_reads_the_last_cent_050858.sql');
    s.play(`create or replace function l_paid(l text,a numeric,seen numeric default null) returns void language sql as $$
      select l_fee(l,a);
      insert into rake_attributions(player_id,club_id,rake_amount,created_at)
        values(lu(l),cl(),coalesce(seen,a),clock_timestamp()); $$;`);
  });

  it('refuses both browser roles before the recount can write', () => {
    for (const role of ['anon', 'authenticated']) {
      expect(s.refusal(`set role ${role}; select fn_ca_promo_recount_unlocks(1);`)).toMatch(
        /permission denied/
      );
    }
  });

  it('agrees with honest unlocks: whole promos, winnings and a started event', () => {
    s.play(`select l_new('rc1'); select l_promo('rc1',100); select l_paid('rc1',130); select l_settle('rc1');
      select l_promo('rc1',20); select l_paid('rc1',400); select l_settle('rc1');
      select l_new('rc2'); select l_promo('rc2',20); select l_buy('rc2','small',20); select l_hand('rc2','small',5,5);
      select l_leave('rc2','small'); select l_paid('rc2',200); select l_settle('rc2');
      select l_new('rc3'); select l_promo('rc3',100); select l_enter('rc3','evrc',50,5); select l_start('evrc');
      select l_paid('rc3',395); select l_settle('rc3');`);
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

  it('counts embedded rake once alongside a positive receipt and ignores unstarted events', () => {
    s.play(`select l_new('spin'); select l_promo('spin',100);
      select l_enter('spin','embedded',20,0); select l_start('embedded');
      select l_enter('spin','explicit',20,5); select l_start('explicit');
      select l_enter('spin','pending',20,0);
      insert into accounting_tournament_fee_sources(player_id,club_id,tournament_id,charged_at,source_charge_ledger_id,rake_credit)
      select user_id,cl(),tournament_id,clock_timestamp(),source_ledger_id,
        case when tournament_id=lt('embedded') then 7.44 else 5 end
      from tournament_refund_entitlements where user_id=lu('spin');
      select l_paid('spin',395,387.56); select l_settle('spin');`);
    expect(recount()).toEqual({ checked: 1, short: 0 });
    expect(
      s.play(
        `select distinct recounted_fees=400 from ca_promo_unlock_receipts u join ca_promo_play_through_grants g on g.id=u.grant_id where g.user_id=lu('spin');`
      )
    ).toBe('t');
  });

  it('closes only a fully evidenced historical difference and leaves repeats and unexplained cents open', () => {
    const sql = migration('_promo_unlock_recount_includes_embedded_tournament_rake.sql');
    s.play(`select l_new('prior'); select l_promo('prior',10);
      select l_enter('prior','prior-spin',5,0); select l_start('prior-spin');
      update tournaments set variant='spin' where id=lt('prior-spin');
      select l_paid('prior',50,42.56); select l_settle('prior');
      select fn_ca_promo_recount_unlocks(1);
      insert into accounting_tournament_fee_sources(player_id,club_id,tournament_id,charged_at,source_charge_ledger_id,source_entitlement_id,rake_credit)
      select user_id,cl(),tournament_id,created_at,source_ledger_id,id,7.44 from tournament_refund_entitlements where user_id=lu('prior');
      insert into ca_drift_incidents(entity_id,metadata,source,classification,status,occurrences,expected_amount,actual_amount,discrepancy_amount)
      select g.user_id,jsonb_build_object('player_club',g.club_id,'last_unlock',u.unlocked_at,'pool_from',u.pool_from,'fees_spent',u.fees_spent),
        'promo_job:unlock_recount','ledger_imbalance','open',n,u.recounted_fees,u.pool_fees,delta
      from ca_promo_unlock_receipts u join ca_promo_play_through_grants g on g.id=u.grant_id
      cross join (values(1,7.44),(2,7.44),(1,7.45)) x(n,delta)
      where g.user_id=lu('prior') and u.step='final';`);
    s.play(sql.slice(sql.indexOf('WITH measured AS'), sql.indexOf('-- @probe-for:')));
    expect(
      s.play('select status from ca_drift_incidents order by occurrences,discrepancy_amount;')
    ).toBe('resolved\nopen\nopen');
  });

  it('catches the unlock code counting a fee twice, once per account', () => {
    s.play(
      `select l_new('rc4'); select l_promo('rc4',100); select l_paid('rc4',400,300); select l_settle('rc4');`
    );
    expect(s.wallet('rc4')).toMatchObject({ cashable: 100 });
    expect(recount()).toEqual({ checked: 1, short: 1 });
    expect(
      s.play(`select source||' '||round(short,2) from lab_incidents where member=lu('rc4');`)
    ).toBe('promo_job:unlock_recount 100.00');
  });

  it('catches a shortage of exactly one cent', () => {
    s.play(
      `select l_new('cent'); select l_promo('cent',100); select l_paid('cent',400,399.99); select l_settle('cent');`
    );
    expect(recount()).toEqual({ checked: 1, short: 1 });
    expect(
      s.play(
        `select source||' '||severity||' '||round(short,2) from lab_incidents where member=lu('cent');`
      )
    ).toBe('promo_job:unlock_recount critical 0.01');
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
    s.play(`select l_new('rc8'); select l_promo('rc8',100); select l_paid('rc8',400,300); select l_settle('rc8');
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
        select id,'final',10,40,40,0,'2020-01-01',now() from ca_promo_play_through_grants where user_id=lu('rc5');`);
    expect(
      s.play(`select (pool_from>now()-interval '1 day')::text||(recounted_at is null)::text from ca_promo_unlock_receipts u
        join ca_promo_play_through_grants g on g.id=u.grant_id where g.user_id=lu('rc5');`)
    ).toBe('truetrue');
    expect(recount()).toEqual({ checked: 1, short: 1 });
  });

  describe('a rule that is behind is told apart from chips nobody paid for', () => {
    const OLD_RULE = [
      ['source_charge_ledger_id AND c.gross_fee > 0', 'source_charge_ledger_id'],
      ['NOT COALESCE(c.gross_fee > 0, false)', 'c.charge_ledger_id IS NULL'],
    ];
    // The audit as it was at 12:35 AM on December 30: one change behind the unlock code.
    const swapRule = (back = false) =>
      s.play(`do $s$ declare d text := pg_get_functiondef('fn_ca_promo_recount_unlocks(integer)'::regprocedure); o text := d;
        begin ${OLD_RULE.map(([now, was]) => {
          const [a, b] = back ? [was, now] : [now, was];
          return `d := replace(d, $q$${a}$q$, $q$${b}$q$);`;
        }).join(' ')} if d = o then raise exception 'rule not found'; end if; execute d; end $s$;`);
    let original = '';
    // Each fee lands in the unlock code's reading and on its raw record at one moment.
    const story = (who: string, cash: number, more = '') =>
      s.play(`select l_new('${who}'); select l_promo('${who}',10);
        do $s$ declare t timestamptz := clock_timestamp(); begin
          insert into lab_fees values(cl(),lu('${who}'),t,${cash});
          insert into rake_attributions(player_id,club_id,rake_amount,created_at) values(lu('${who}'),cl(),${cash},t);
        end $s$; ${more} select l_settle('${who}');`);
    const spin = (
      who: string,
      event: string,
      credit: number,
      on: number,
      receipt = 0,
      start = true
    ) =>
      `select l_enter('${who}','${event}',5,${receipt}); ${start ? `select l_start('${event}');` : ''}
       do $s$ declare t timestamptz := clock_timestamp(); begin
         insert into lab_fees values(cl(),lu('${who}'),t,${credit});
         insert into accounting_tournament_fee_sources(player_id,club_id,tournament_id,charged_at,source_charge_ledger_id,rake_credit)
           select user_id,cl(),tournament_id,t,source_ledger_id,${on} from tournament_refund_entitlements
            where user_id=lu('${who}') and tournament_id=lt('${event}');
       end $s$;`;
    const filed = (who: string) =>
      s.play(`select source||' '||classification||' '||severity||' '||round(short,2)
        from lab_incidents where member=lu('${who}');`);

    beforeAll(() => {
      recount();
      original = s.play(
        `select md5(pg_get_functiondef('fn_ca_promo_recount_unlocks(integer)'::regprocedure));`
      );
      swapRule();
      s.play(
        `create table if not exists ca_drift_incidents();
        alter table ca_drift_incidents add column if not exists source text, add column if not exists metadata jsonb, add column if not exists last_seen_at timestamptz;
        ${newestFunctionText('ca_money_finding_read')};`
      );
    });
    afterAll(() => {
      s.migrate('_a_promo_recount_rule_gap_is_not_a_money_loss.sql');
      s.migrate('_the_promo_recount_reads_the_last_cent_050858.sql');
      expect(
        s.play(
          `select md5(pg_get_functiondef('fn_ca_promo_recount_unlocks(integer)'::regprocedure));`
        )
      ).toBe(original);
    });

    it('files the December 30 case as a warning that names the exact charge', () => {
      story('gap', 32.56, spin('gap', 'gap-spin', 7.44, 7.44));
      expect(s.wallet('gap').promo).toBe(0);
      expect(recount()).toEqual({ checked: 1, short: 0, rule_disagreements: 1 });
      expect(filed('gap')).toBe('promo_job:unlock_recount_rule reporting_mismatch warning 7.44');
      const charge = s.play(
        `select source_ledger_id from tournament_refund_entitlements where user_id=lu('gap');`
      );
      const meta = JSON.parse(s.play(`select metadata from lab_incidents where member=lu('gap');`));
      expect(meta).toMatchObject({
        fees_claimed: 40,
        unlock_reading: 40,
        fees_without_a_record: 0,
      });
      expect(meta.charges_counted_differently).toHaveLength(1);
      expect(meta.charges_counted_differently[0]).toMatchObject({
        unlock_credited: 7.44,
        audit_counted: 0,
        charges: [{ kind: 'tournament_charge', id: charge, fee: 7.44 }],
      });
    });

    it.each([
      [
        'a fee with no record, even beside a rule gap',
        'none',
        32.56,
        `insert into lab_fees values(cl(),lu('none'),clock_timestamp(),5);` +
          spin('none', 'none-spin', 2.44, 2.44),
        '7.44',
      ],
      [
        'more credited than the record holds',
        'more',
        32.56,
        spin('more', 'more-spin', 7.44, 5),
        '7.44',
      ],
      [
        'one charge credited from both of its records',
        'twice',
        30,
        spin('twice', 'twice-spin', 5, 5, 5),
        '5.00',
      ],
      [
        'a fee of an event that never started',
        'early',
        32.56,
        spin('early', 'early-spin', 7.44, 7.44, 0, false),
        '7.44',
      ],
    ])('keeps %s a critical shortage', (_what, who, cash, more, short) => {
      story(who, cash, more);
      expect(s.wallet(who).promo).toBe(0);
      expect(recount()).toEqual({ checked: 1, short: 1 });
      expect(filed(who)).toBe(`promo_job:unlock_recount ledger_imbalance critical ${short}`);
      expect(secondReading(who)).toEqual({ state: 'stands', amount: Number(short) });
    });

    /* THE OWNER'S DOOR READS IT AGAIN (20270101213000). On December 30 it could not, and 7.44
       chips that were never missing were sent at once. */
    const secondReading = (who: string) =>
      JSON.parse(
        s.play(`select smarter_private.ca_money_finding_read(jsonb_populate_record(null::ca_drift_incidents,
          jsonb_build_object('source','promo_job:unlock_recount','metadata',metadata))) from lab_incidents where member=lu('${who}');`)
      );
    it('files the critical when the comparison itself cannot be made', () => {
      story('blind', 32.56, spin('blind', 'blind-spin', 7.44, 7.44));
      s.play(
        `alter function fn_ca_promo_fee_events(uuid,uuid,timestamptz,timestamptz) rename to l_payer_away;`
      );
      expect(recount()).toEqual({ checked: 1, short: 1 });
      s.play(
        `alter function l_payer_away(uuid,uuid,timestamptz,timestamptz) rename to fn_ca_promo_fee_events;`
      );
      expect(filed('blind')).toBe('promo_job:unlock_recount ledger_imbalance critical 7.44');
      expect(
        s.play(`select metadata->>'comparison_error' from lab_incidents where member=lu('blind');`)
      ).toContain('fn_ca_promo_fee_events');
      // Read again, the comparison can be made: the fee is on its record and no chips are missing.
      expect(secondReading('blind')).toMatchObject({
        state: 'stands',
        amount: 0,
        why: expect.stringContaining('on a raw record'),
      });
      // Once the recount's own rule counts the fee there is nothing left to find.
      swapRule(true);
      expect(secondReading('blind')).toEqual({ state: 'gone' });
      swapRule();
    });

    it('a recount that reads another way is not read again: the finding is sent', () => {
      s.play(
        `alter function fn_ca_promo_recount_unlocks(integer) rename to l_recount_away;
         create function fn_ca_promo_recount_unlocks(integer) returns jsonb language sql as $$select '{}'::jsonb$$;`
      );
      expect(secondReading('blind')).toMatchObject({ state: 'unreadable' });
      s.play(`drop function fn_ca_promo_recount_unlocks(integer);
        alter function l_recount_away(integer) rename to fn_ca_promo_recount_unlocks;`);
    });
  });

  it('runs in the hourly promo audit', () => {
    s.play(
      `select l_new('rc6'); select l_promo('rc6',100); select l_paid('rc6',400); select l_settle('rc6');`
    );
    expect(
      JSON.parse(s.play(`select fn_ca_promo_run_scheduled_leak_audit(2)->'unlock_recount';`))
    ).toEqual({ checked: 1, short: 0 });
  });
});
