/**
 * LAW: NO CASHOUT REQUEST WHILE FREE CHIPS STILL NEED FEES (owner, 2026-12-27).
 *
 * Dan: "IT CAN'T EVEN ALLOW A REQUEST TO BE REQUESTED IF THEY AREN'T ELGIBLE!" and "THEY NEED TO
 * DEPOSIT MORE THEN THEY RECEIVED IN PROMO CHIPS".
 *
 * WHY THIS BROKE: only the free chips and what they won were held back, so a player with an
 * unfinished promo could ask for everything else, and the owner's forecast listed him as ready.
 * One function now answers for the request, the wallet, the forecast and the other ways out.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newestFunction, promoRulesToday } from './helpers/promoRulesToday';
import type { PromoStory } from './helpers/promoStory';

let s: PromoStory;
const UNPAID = 'cashier_promo_rake_unpaid';
const ask = (who: string, chips: number) => s.refusal(`select d_ask('${who}',${chips});`);
const player = (who: string, promo: number, deposited: number, fees = 0) =>
  s.play(`select l_new('${who}'); select l_promo('${who}',${promo});
    ${deposited ? `select l_dep('${who}',${deposited});` : ''}
    ${fees ? `select l_fee('${who}',${fees});` : ''} select l_settle('${who}');`);

beforeAll(() => {
  s = promoRulesToday();
  s.migrate('_promo_cashouts_wait_for_the_owner_and_the_last_chip_stays.sql');
  // Production's own later edit of the side doors (20261227), which the shared rig does not play.
  s.play(newestFunction('smarter_private.promo_side_door_guard', '20261228014147'));
  s.play('alter table union_clubs add column if not exists joined_at timestamptz;');
  s.play(`select l_new('boss'); update clubs set owner_id=lu('boss') where id=cl();`);
}, 240_000);
afterAll(() => s?.stop());

it('before: his own chips could be asked for with every fee still owed', () => {
  player('before', 100, 80);
  expect(ask('before', 60)).toBeNull();
});

describe('on the rule that replaces it', () => {
  beforeAll(() => s.migrate('_no_cashout_before_the_promo_rake_unless_deposits_pass_the_pr.sql'));

  it('refuses any amount, and says how much is left', () => {
    player('huck', 100, 80);
    expect(s.wallet('huck')).toMatchObject({ cashable: 80, owed: 400, promoOnly: false });
    const no = ask('huck', 50);
    expect(no).toContain(UNPAID);
    expect(no).toContain('400.00');
    expect(s.play(`select count(*) from cashout_requests where player_id=lu('huck');`)).toBe('0');
    expect(s.wallet('huck').wallet).toBe(180);
  });

  it('part of the fees is not enough, all of them is', () => {
    s.play(`select l_fee('huck',399); select l_settle('huck');`);
    expect(ask('huck', 50)).toContain('1.00');
    s.play(`select l_fee('huck',1); select l_settle('huck');`);
    expect(ask('huck', 50)).toBeNull();
  });

  it('a second promo blocks him again until it is paid too', () => {
    player('two', 50, 20, 200);
    s.play(`select l_promo('two',30); select l_settle('two');`);
    expect(ask('two', 50)).toContain(UNPAID);
  });

  it('deposits must be more than the promo, not the same', () => {
    player('same', 60, 60);
    expect(ask('same', 50)).toContain(UNPAID);
    player('more', 60, 61);
    expect(ask('more', 50)).toBeNull();
  });

  it('a promo he lost no longer stops him, and a player who never had one is never stopped', () => {
    s.play(`select l_new('lost'); select l_promo('lost',50); select l_buy('lost','small',50);
      select l_hand('lost','small',50,-50); select l_leave('lost','small');
      select l_dep('lost',50); select l_older(2); select fn_ca_promo_expire_principal(100);`);
    expect(ask('lost', 50)).toBeNull();
    s.play(`select l_new('never'); select l_dep('never',60);`);
    expect(ask('never', 50)).toBeNull();
  });

  it('he cannot move them out by ticket instead, beyond what he bought', () => {
    player('side', 100, 80);
    const ticket = (chips: number) =>
      s.refusal(`begin; create temp table t as select l_led('side','player_wallet',lu('side'),'escrow',lu('side'),
        'ticket_issue',${chips}) as id; select smarter_private.promo_side_door_guard(id) from t; rollback;`);
    expect(ticket(81)).toContain('Through A Cashout Request');
    expect(ticket(80)).toBeNull();
  });

  it('the wallet is told the same thing the request is', () => {
    player('reads', 100, 80);
    const read = () =>
      JSON.parse(s.play(`select d_as('reads'); select fn_ca_my_cashout_timeline(cl(),1);`).trim());
    expect(read()).toMatchObject({ promo_fees_first: 400, promo_received: 100 });
    s.play(`select l_dep('reads',21);`);
    expect(read()).toMatchObject({ promo_fees_first: null, promo_received: null });
  });

  it('the forecast counts only players who can ask, and says from when', () => {
    s.play(`delete from cashout_requests;`);
    // Old enough two minutes from now, so before the payout day ends on every day of the month.
    // Five days old, he was left off, rightly, from the 7th to the 15th.
    s.play(
      `select l_new('young'); update profiles set created_at = now() - interval '14 days' + interval '2 minutes' where id = lu('young');
        select l_promo('young',80); select l_fee('young',320); select l_settle('young');`
    );
    const seen = JSON.parse(
      s.play(`select d_as('boss'); select fn_ca_promo_payout_forecast(cl());`).trim()
    );
    const names = seen.players.map((p: { player_name: string }) => p.player_name);
    expect(names).toContain('young');
    for (const blocked of ['two', 'same']) expect(names).not.toContain(blocked);
    expect(seen.blocked_count).toBeGreaterThanOrEqual(2);
    const young = seen.players.find((p: { player_name: string }) => p.player_name === 'young');
    expect(Date.parse(young.can_ask_from)).toBeGreaterThan(Date.now());
  });
});

it('every door asks the one function', () => {
  for (const name of [
    'public.fn_ca_promo_cashout_eligibility_guard',
    'public.fn_ca_my_cashout_timeline',
    'public.fn_ca_promo_payout_forecast',
    'smarter_private.promo_side_door_guard',
  ])
    expect(newestFunction(name), name).toContain('fn_ca_promo_cashout_block(');
});

describe('every credit counts even after the chips are gone', () => {
  beforeAll(() => {
    // Production wraps this SQL expression in PL/pgSQL. Play its actual preimage.
    const signature = newestFunction('public.fn_ca_promo_fee_state_signature', '20261229062647');
    s.play(signature);
    s.migrate('_every_promo_credit_raises_the_cashout_requirement.sql');
  });
  it('removes the larger deposit exception and keeps lost credits in the total', () => {
    expect(s.wallet('lost')).toMatchObject({ promo: 0, owed: 200 });
    expect(
      s.refusal(
        "select fn_ca_promo_cashout_eligibility_guard('hold',cl(),lu('lost'),lu('lost'),50);"
      )
    ).toContain(UNPAID);
    player('larger', 50, 500);
    expect(ask('larger', 50)).toContain(UNPAID);
    player('clean', 0.5, 60, 2);
    expect(ask('clean', 50)).toBeNull();
  });
  it('adds every new credit, retains earned fees and refuses one cent short', () => {
    player('credits', 50, 500);
    s.play("select l_promo('credits',67.97); select l_settle('credits');");
    expect(ask('credits', 50)).toContain('471.88');
    s.play("select l_fee('credits',471.87); select l_settle('credits');");
    expect(ask('credits', 50)).toContain('0.01');
    s.play("select l_fee('credits',0.01); select l_settle('credits');");
    expect(ask('credits', 50)).toBeNull();
    s.play("select l_promo('credits',1.25);");
    expect(s.refusal("select d_decide('boss','credits','approval');")).toContain(UNPAID);
    expect(s.play("select status from cashout_requests where player_id=lu('credits');")).toBe(
      'pending'
    );
    expect(s.refusal("select d_decide('boss','credits','release');")).toBeNull();
  });

  it('counts 2x profit separately and never recycles it into the next credit', () => {
    s.play(`select l_new('gain'); select l_dep('gain',5); select l_promo('gain',100); select l_promo('gain',50);
      select l_buy('gain','small',55); select l_hand('gain','small',55,55); select l_leave('gain','small');
      select l_fee('gain',699.99); select l_settle('gain');`);
    expect(s.wallet('gain')).toMatchObject({ wins: 50, owed: 600 });
    s.play("select l_fee('gain',0.01); select l_settle('gain');");
    expect(s.wallet('gain')).toMatchObject({ wins: 0 });
    s.play("select l_promo('gain',25); select l_settle('gain');");
    expect(s.wallet('gain')).toMatchObject({ paid: 600, owed: 700, promo: 25 });
  });

  it('reports 143.68 still due for 67.97 received with 128.20 already earned', () => {
    player('example', 50, 0, 128.2);
    s.play("select l_promo('example',17.97); select l_settle('example');");
    expect(s.wallet('example')).toMatchObject({ paid: 128.2, owed: 271.88 });
    const read = JSON.parse(
      s.play("select d_as('example'); select fn_ca_my_cashout_timeline(cl(),1);")
    );
    expect(read).toMatchObject({ promo_received: 67.97, promo_fees_first: 143.68 });
    expect(ask('example', 50)).toContain(UNPAID);
  });
});

// The first grants were prospective. Old credits now participate without a second payment.
it('includes historical Kings credits once, keeps prior fees and creates no second wallet credit', () => {
  s.play(`
    ${newestFunction('public.fn_ca_promo_grant_notice', '20261229173152')}
    ${newestFunction('public.fn_ca_promo_play_through_on_ledger', '20261229173152')}
    alter table chip_ledger add column if not exists from_label text;
    create table if not exists ca_promo_daily_prizes(ledger_id uuid primary key,grant_id uuid);
    create or replace function cl() returns uuid language sql immutable as $$select 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid$$;
    select l_new('prior'); select l_dep('prior',500);
    update ca_promo_play_through_settings set enforced_from=now()+interval '1 day';
    select l_new('historic'); select l_dep('historic',500);
    select l_promo('historic',25);
    update chip_ledger set created_at='2026-11-01' where to_entity_id=lu('historic') and category='promo_send';
    select l_promo('prior',50);
    update chip_ledger set created_at='2026-11-01' where to_entity_id=lu('prior') and category='promo_send';
    select l_fee('prior',128.20);
    update ca_promo_play_through_settings set enforced_from=now()-interval '1 day';
    select l_promo('prior',67.97);
  `);
  expect(s.wallet('prior').owed).toBe(271.88);
  const wallet = s.wallet('prior').wallet;
  s.migrate('_kings_lifetime_promo_credits_before_tracking.sql');
  expect(s.wallet('prior')).toMatchObject({ wallet, owed: 471.88, paid: 128.2 });
  expect(
    s.play(
      "select count(*) from ca_promo_play_through_grants where close_reason='historical' and remaining=0"
    )
  ).toBe('2');
  expect(s.wallet('historic')).toMatchObject({ owed: 100, promo: 0, wallet: 525 });
  expect(
    s.refusal(
      "select fn_ca_promo_cashout_eligibility_guard('hold',cl(),lu('historic'),lu('historic'),0.01)"
    )
  ).toContain(UNPAID);
  expect(
    s.refusal(
      "select fn_ca_promo_cashout_eligibility_guard('approval',cl(),lu('prior'),lu('prior'),0.01)"
    )
  ).toContain('343.68');
  s.play("select l_promo('prior',1);");
  expect(s.wallet('prior').owed).toBe(475.88);
});

it('retires a warm fee cache when a late entry posts in an already running tournament', () => {
  // The standard story fixture disables cache hits. Exercise the installed reader here.
  s.play(newestFunction('public.fn_ca_promo_fee_state_is_current'));
  s.play(`select l_new('latefee'); select l_promo('latefee',32.59);
    select l_fee('latefee',1.50);
    insert into tournaments(id,club_id,status,started_at,buy_in_amount,buy_in_fee)
      values(lt('running'),cl(),'RUNNING',clock_timestamp(),10,1.50);
    select fn_ca_promo_fee_state_refresh(cl(),lu('latefee'));
    select l_enter('latefee','running',11.50,1.50);`);
  const warm = () => s.play("select fn_ca_promo_fee_state_is_current(cl(),lu('latefee'));");
  expect(warm()).toBe('t');
  expect(s.wallet('latefee').paid).toBe(1.5);
  s.migrate('_promo_fee_cache_follows_earning_generation.sql');
  expect(warm()).toBe('f');
  expect(s.wallet('latefee')).toMatchObject({ owed: 130.36, paid: 3 });
  s.play("select fn_ca_promo_fee_state_refresh(cl(),lu('latefee'));");
  expect(warm()).toBe('t');
  s.play(`insert into tournaments(id,club_id,status,started_at,buy_in_amount,buy_in_fee)
    values(lt('second'),cl(),'RUNNING',clock_timestamp(),10,1.50);
    select l_enter('latefee','second',11.50,1.50);`);
  expect(warm()).toBe('f');
  expect(s.wallet('latefee').paid).toBe(4.5);
});

describe('lost or closed promos do not block deposits, and Spin fees count (2026-12-30)', () => {
  beforeAll(() => {
    s.play(newestFunction('public.fn_ca_promo_fee_events', '20261230055000'));
    s.migrate('_closed_promos_do_not_block_cashouts_and_spin_fees_count.sql');
  });

  it('unblocks deposits once all promo chips are lost or closed, while still blocking open promos', () => {
    expect(s.wallet('lost')).toMatchObject({ promo: 0, owed: 0 });
    expect(
      s.refusal(
        "select fn_ca_promo_cashout_eligibility_guard('hold',cl(),lu('lost'),lu('lost'),50);"
      )
    ).toBeNull();
    expect(s.wallet('historic')).toMatchObject({ promo: 0, owed: 0 });
    expect(
      s.refusal(
        "select fn_ca_promo_cashout_eligibility_guard('hold',cl(),lu('historic'),lu('historic'),0.01);"
      )
    ).toBeNull();
    // An account with an open promo grant in this club still cannot cash out before paying 4x fees.
    expect(
      s.refusal(
        "select fn_ca_promo_cashout_eligibility_guard('hold',cl(),lu('prior'),lu('prior'),50);"
      )
    ).toContain(UNPAID);
  });

  it('credits Spin & Go embedded rake when fee consumption receipt has gross_fee = 0 without double-counting MTT fees', () => {
    s.play(`
      select l_new('spinner');
      select l_promo('spinner', 10);
      select l_dep('spinner', 40);
      insert into tournaments(id, club_id, status, started_at, buy_in_amount, buy_in_fee)
        values (lt('spin20'), cl(), 'RUNNING', clock_timestamp(), 20, 0);
      select l_enter('spinner', 'spin20', 20, 0);
      insert into accounting_tournament_fee_sources(
        id, club_id, tournament_id, player_id, rake_record_id, source_charge_ledger_id, charged_at, rake_credit
      )
      select gen_random_uuid(), cl(), lt('spin20'), lu('spinner'), gen_random_uuid(), l.id, clock_timestamp(), 1.60
        from chip_ledger l
       where l.to_entity_id = lt('spin20') and l.from_entity_id = lu('spinner')
       order by l.created_at desc limit 1;
      -- Also enter a regular MTT with gross_fee = 1.50 in both tables: must count once, not twice.
      insert into tournaments(id, club_id, status, started_at, buy_in_amount, buy_in_fee)
        values (lt('mtt10'), cl(), 'RUNNING', clock_timestamp(), 10, 1.50);
      select l_enter('spinner', 'mtt10', 11.50, 1.50);
      insert into accounting_tournament_fee_sources(
        id, club_id, tournament_id, player_id, rake_record_id, source_charge_ledger_id, charged_at, rake_credit
      )
      select gen_random_uuid(), cl(), lt('mtt10'), lu('spinner'), gen_random_uuid(), l.id, clock_timestamp(), 1.50
        from chip_ledger l
       where l.to_entity_id = lt('mtt10') and l.from_entity_id = lu('spinner')
       order by l.created_at desc limit 1;
      select fn_ca_promo_fee_state_refresh(cl(), lu('spinner'));
    `);
    expect(s.wallet('spinner')).toMatchObject({ owed: 40, paid: 3.1 });
  });
});

describe('under 25 promo chips with over 25 unrestricted deposit unblocks cashable balance (2026-12-30)', () => {
  beforeAll(() => {
    s.migrate('_under_25_promo_with_over_25_deposit_unblocks_cashable.sql');
  });

  it('unblocks cashout of deposited chips and profits when open promo < 25 and net deposit > 25, while keeping promo locked', () => {
    // 10 promo chips (< 25) + 50 real deposit (> 25) + 30 cash-game profit = 90 wallet, 80 cashable, 10 locked.
    s.play(`
      select l_new('partial_ok');
      select l_promo('partial_ok', 10);
      select l_dep('partial_ok', 50);
      select l_buy('partial_ok', 'small', 50);
      select l_hand('partial_ok', 'small', 50, 30);
      select l_leave('partial_ok', 'small');
      select l_settle('partial_ok');
    `);
    expect(s.wallet('partial_ok')).toMatchObject({ promo: 10, cashable: 80, owed: 40 });
    expect(
      s.refusal(
        "select fn_ca_promo_cashout_eligibility_guard('hold',cl(),lu('partial_ok'),lu('partial_ok'),80);"
      )
    ).toBeNull();
  });

  it('still blocks when deposit is 25 or less, or when open promo is 25 or more', () => {
    player('dep25', 10, 25);
    expect(
      s.refusal(
        "select fn_ca_promo_cashout_eligibility_guard('hold',cl(),lu('dep25'),lu('dep25'),25);"
      )
    ).toContain(UNPAID);

    player('promo25', 25, 100);
    expect(
      s.refusal(
        "select fn_ca_promo_cashout_eligibility_guard('hold',cl(),lu('promo25'),lu('promo25'),50);"
      )
    ).toContain(UNPAID);
  });
});

describe('hardened open-promo scoping, sub-1 prize, 14-day depositor exemption, agent routing, and staff diagnostic (2026-12-30)', () => {
  beforeAll(() => {
    s.migrate('_harden_open_promo_scoping_age_exempt_sub1_and_staff_diag.sql');
  });

  it('old lost promos stay permanently gone even after a player later receives a new promo', () => {
    // 'lost' previously lost 50 promo chips (closed). Give him a fresh 10 promo chip grant now:
    // his 4x target must be 40 (4 * 10), NOT 240 (4 * (50 + 10)).
    s.play(`
      select l_new('fresh_after_lost');
      select l_promo('fresh_after_lost', 50);
      select l_buy('fresh_after_lost', 'small', 50);
      select l_hand('fresh_after_lost', 'small', 50, -50);
      select l_leave('fresh_after_lost', 'small');
      select l_settle('fresh_after_lost');
      select l_promo('fresh_after_lost', 10);
      select l_settle('fresh_after_lost');
    `);
    expect(s.wallet('fresh_after_lost')).toMatchObject({ promo: 10, owed: 40 });
    expect(
      s.refusal(
        "select fn_ca_promo_cashout_eligibility_guard('hold',cl(),lu('fresh_after_lost'),lu('fresh_after_lost'),10);"
      )
    ).toContain('40.00');
  });

  it('sub-1-chip unplayed promo prize (0.12 wheel spin) never blocks cashable balance', () => {
    s.play(`
      select l_new('tiny_wheel');
      select l_dep('tiny_wheel', 20);
      select l_promo('tiny_wheel', 0.12);
      select l_settle('tiny_wheel');
    `);
    expect(
      s.refusal(
        "select fn_ca_promo_cashout_eligibility_guard('hold',cl(),lu('tiny_wheel'),lu('tiny_wheel'),20);"
      )
    ).toBeNull();
  });

  it('exempts new-account real depositors (>= 25 deposited) from 14-day hold on own cashable chips and routes immediately to agent', () => {
    s.play(`
      select l_new('new_dep');
      update profiles set created_at = now() - interval '1 day' where id = lu('new_dep');
      select l_promo('new_dep', 5);
      select l_dep('new_dep', 100);
      select l_settle('new_dep');
    `);
    expect(
      s.refusal(
        "select fn_ca_promo_cashout_eligibility_guard('hold',cl(),lu('new_dep'),lu('new_dep'),100);"
      )
    ).toBeNull();
    // Routes directly to agent (is_promo = false), NOT held for the 15th.
    expect(s.play("select fn_ca_promo_cashout_is_promo(cl(),lu('new_dep'),100,0);")).toBe('f');
  });

  it('staff diagnostic reports clear vs blocked reasons accurately and refuses non-staff', () => {
    // Non-staff authenticated player is refused.
    expect(
      s.refusal(
        "begin; select set_config('lab.role','authenticated',true); select d_as('partial_ok'); select fn_ca_staff_member_cashout_diagnostic(cl(), lu('partial_ok')); rollback;"
      )
    ).toContain('staff_diagnostic_forbidden');

    // Club owner (staff) gets the full breakdown.
    const clearDiag = JSON.parse(
      s
        .play(
          "begin; select set_config('lab.role','authenticated',true); select d_as('boss'); select fn_ca_staff_member_cashout_diagnostic(cl(), lu('partial_ok')); commit;"
        )
        .trim()
        .split('\n')
        .at(-1)!
    );
    expect(clearDiag).toMatchObject({
      blocked: false,
      block_reason: null,
      open_promo_chips: 10,
      cashable_now: 80,
      routes_to: 'agent_immediate',
    });

    const blockedDiag = JSON.parse(
      s
        .play(
          "begin; select set_config('lab.role','authenticated',true); select d_as('boss'); select fn_ca_staff_member_cashout_diagnostic(cl(), lu('promo25')); commit;"
        )
        .trim()
        .split('\n')
        .at(-1)!
    );
    expect(blockedDiag).toMatchObject({
      blocked: true,
      block_reason: 'promo_rake_unpaid',
      open_promo_chips: 25,
    });
  });

  it('rake-to-promo parity: Spin, SNG, MTT, and Cash game fees all credit once with zero $0 drops', () => {
    s.play(`
      select l_new('parity_player');
      select l_promo('parity_player', 20);
      select l_dep('parity_player', 100);
    `);
    s.play(`
      -- 1) Cash game rake: 1.25 (real rake_attributions + ca_promo_cash_hand_clocks)
      do $$
      declare h uuid := gen_random_uuid();
      begin
        insert into ca_promo_cash_hand_clocks(hand_id, table_id, hand_number, accepted_at)
          values (h, lt('small'), 1, clock_timestamp());
        insert into rake_attributions(hand_id, club_id, player_id, rake_amount, created_at)
          values (h, cl(), lu('parity_player'), 1.25, clock_timestamp());
      end $$;
      -- 2) Spin & Go (buy_in_fee = 0, embedded rake_credit = 1.60)
      insert into tournaments(id, club_id, status, started_at, buy_in_amount, buy_in_fee)
        values (lt('p_spin'), cl(), 'RUNNING', clock_timestamp(), 20, 0);
      select l_enter('parity_player', 'p_spin', 20, 0);
      insert into accounting_tournament_fee_sources(
        id, club_id, tournament_id, player_id, rake_record_id, source_charge_ledger_id, charged_at, rake_credit
      )
      select gen_random_uuid(), cl(), lt('p_spin'), lu('parity_player'), gen_random_uuid(), l.id, clock_timestamp(), 1.60
        from chip_ledger l
       where l.to_entity_id = lt('p_spin') and l.from_entity_id = lu('parity_player')
       order by l.created_at desc limit 1;
      -- 3) SNG (buy_in_fee = 1.00)
      insert into tournaments(id, club_id, status, started_at, buy_in_amount, buy_in_fee)
        values (lt('p_sng'), cl(), 'RUNNING', clock_timestamp(), 10, 1.00);
      select l_enter('parity_player', 'p_sng', 11, 1.00);
      insert into accounting_tournament_fee_sources(
        id, club_id, tournament_id, player_id, rake_record_id, source_charge_ledger_id, charged_at, rake_credit
      )
      select gen_random_uuid(), cl(), lt('p_sng'), lu('parity_player'), gen_random_uuid(), l.id, clock_timestamp(), 1.00
        from chip_ledger l
       where l.to_entity_id = lt('p_sng') and l.from_entity_id = lu('parity_player')
       order by l.created_at desc limit 1;
      -- 4) MTT (buy_in_fee = 2.50)
      insert into tournaments(id, club_id, status, started_at, buy_in_amount, buy_in_fee)
        values (lt('p_mtt'), cl(), 'RUNNING', clock_timestamp(), 25, 2.50);
      select l_enter('parity_player', 'p_mtt', 27.50, 2.50);
      insert into accounting_tournament_fee_sources(
        id, club_id, tournament_id, player_id, rake_record_id, source_charge_ledger_id, charged_at, rake_credit
      )
      select gen_random_uuid(), cl(), lt('p_mtt'), lu('parity_player'), gen_random_uuid(), l.id, clock_timestamp(), 2.50
        from chip_ledger l
       where l.to_entity_id = lt('p_mtt') and l.from_entity_id = lu('parity_player')
       order by l.created_at desc limit 1;
      select fn_ca_promo_fee_state_refresh(cl(), lu('parity_player'));
    `);
    // Exact sum: 1.25 (cash) + 1.60 (Spin) + 1.00 (SNG) + 2.50 (MTT) = 6.35
    expect(s.wallet('parity_player')).toMatchObject({ owed: 80, paid: 6.35 });
  });
});
