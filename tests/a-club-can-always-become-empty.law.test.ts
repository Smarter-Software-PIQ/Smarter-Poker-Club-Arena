/**
 * LAW: AN OWNER CAN EMPTY THE CLUB BANK, KNOWING WHAT IT COSTS (Ruling 27, rule 11, 2027-01-01).
 *
 * A club joins a union with nothing left in it, and every new club opens with 100,000 chips of its
 * own. Nothing but closing the club gave them up, so no fresh club could ever join. Its owner can
 * now give them back to the Mint, by name, once nobody else holds any, and sees every amount first.
 * Production's own functions and journal are played on bare tables, and every chip that moves is in
 * the journal once.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PromoStory } from './helpers/promoStory';
import {
  ask,
  event,
  given,
  JOIN,
  OWN,
  OWNER,
  PLAYER,
  REFUSED,
  route,
  UNION,
  unionFence,
} from './helpers/unionFence';

let then: PromoStory;
let s: PromoStory;
beforeAll(() => {
  then = unionFence('on 2027-01-01');
  s = unionFence('today');
}, 180_000);
afterAll(() => {
  then?.stop();
  s?.stop();
});

const pool = (
  balance: number,
  seed: number,
  wallet = "'chip_treasury'",
  club = OWN
) => `insert into spin_bonus_pools(club_id, owner_kind, balance, seeded_amount, seed_source_wallet, is_active)
  values (${club}, 'club', ${balance}, ${seed}, ${wallet}, true)
  on conflict (club_id) do update set balance = excluded.balance, seeded_amount = excluded.seeded_amount,
    seed_source_wallet = excluded.seed_source_wallet, is_active = true;`;
describe('a fresh club goes into a union', () => {
  /** What a new club holds: 100,000 from the Mint, 200 of it in Spins and 100 in the jackpot. */
  const FRESH = given(`update clubs set chip_treasury = 99700 where id = ${OWN}; ${pool(200, 200)}
    update bbj_pools set main_balance = 100 where club_id = ${OWN};`);
  const as = (who: string) => `select set_config('test.uid', ${who}::text, true);`;
  const REQUEST = "'c0000000-0000-4000-8000-000000000001'";
  /** The total is what the page showed the owner, so a case that moves chips later names the old one. */
  const empty = (name = 'Own Club', total: number | string = 100000, request = REQUEST) =>
    `fn_club_empties_its_bank(${OWN}, '${name}', ${total}, ${request})`;

  it('it could not: no step an owner had emptied it', () => {
    expect(route(then, `${FRESH} select fn_spin_deactivate(${OWN}, ${OWNER});`)).toBe(
      'This club still holds chips and cannot join a union yet.'
    );
  });

  it('two steps: empty the club bank, then join', () => {
    expect(route(s, FRESH)).toBe(REFUSED);
    expect(route(s, `${FRESH} ${as(OWNER)} select ${empty()};`)).toBe('joined');
    const seen = `select format('%s left, %s retired, %s on the register', (fn_club_union_join_blockers(${OWN})->>'total')::numeric,
      (select trim_scale(sum(amount)) from chip_ledger where to_type = 'chip_retirement'), (select trim_scale(sum(amount)) from ca_mint_ledger where action = 'burn'))`;
    expect(ask(s, `${FRESH} ${as(OWNER)} select ${empty()};`, seen)).toBe(
      '0 left, 100000 retired, 100000 on the register'
    );
  });

  it('the eight empty Spins the engine keeps open do not stop it, and are closed', () => {
    const waiting = given(
      `insert into tournaments(id, club_id, tournament_type, status) select gen_random_uuid(), ${OWN}, 'SPIN', 'REGISTERING' from generate_series(1, 8);`
    );
    expect(route(s, `${FRESH} ${waiting} ${as(OWNER)} select ${empty()};`)).toBe('joined');
  });

  it('every wallet the club has is journaled once, to the cent, and promo never enters the bank', () => {
    const all =
      given(`update clubs set chip_treasury = 99.17, promo_balance = 12.5, insurance_balance = 3.03 where id = ${OWN};
      ${pool(230.4, 200)} update bbj_pools set main_balance = 140.25, backup_balance = 20.1 where club_id = ${OWN};`);
    const legs = `select string_agg(from_type || '>' || to_type || ' ' || trim_scale(amount), ', ' order by created_at, amount) from chip_ledger`;
    expect(ask(s, `${all} ${as(OWNER)} select ${empty('Own Club', 505.45)};`, legs)).toBe(
      'spin_reserve>club_treasury 200, spin_reserve>club_treasury 30.4, bbj_pool>club_treasury 160.35, insurance_bank>club_treasury 3.03, promo_wallet>chip_retirement 12.5, club_treasury>chip_retirement 492.95'
    );
    const register = `select string_agg(trim_scale(amount)::text, '+' order by amount) from ca_mint_ledger where action = 'burn' and chip_ledger_id is not null`;
    expect(ask(s, `${all} ${as(OWNER)} select ${empty('Own Club', 505.45)};`, register)).toBe(
      '12.5+492.95'
    );
  });

  it('a Spins seed that came from promo goes back to promo and is retired there', () => {
    const promo = given(`update clubs set chip_treasury = 10 where id = ${OWN};
      ${pool(230, 200, "'promo_balance'")}`);
    expect(route(s, `${promo} ${as(OWNER)} select ${empty('Own Club', 240)};`)).toBe('joined');
  });

  /** What is still owed is paid from this bank. Each of these went through before. */
  const WEEK = `'2026-12-28 08:00+00'::timestamptz`;
  const rake = `insert into accounting_cash_rake_sources values (${OWN}, null, ${WEEK} + interval '1 day');`;
  const fee = `insert into accounting_tournament_fee_sources values (${PLAYER}, ${OWN}, null);
    insert into accounting_tournament_recognized_sources values (${PLAYER}, ${WEEK} + interval '1 day', 'earned');`;
  const run = (done: string) =>
    `insert into accounting_routed_settlement_runs values (${OWN}, ${WEEK}, ${WEEK} + interval '7 days', ${done});`;
  const MONDAY = 'After The Week Closes On Monday. Empty The Bank After That.';
  const OPEN_WEEK =
    'This Club Took Rake In A Week That Is Not Paid Out Yet. It Closes On Monday. Empty The Bank After That.';
  it.each([
    [
      'rakeback and commission',
      `insert into rakeback_periods values (${OWN}, ${PLAYER}, 4, 'pending'); insert into agent_commissions_unsettled values (${OWN}, ${PLAYER}, 6);`,
      `You Still Owe 4.00 Chips In Rakeback To Your Players And 6.00 Chips In Commission To Your Agents. They Are Paid ${MONDAY}`,
    ],
    [
      'rakeback alone',
      `insert into rakeback_periods values (${OWN}, ${PLAYER}, 0.11, 'pending');`,
      `You Still Owe 0.11 Chips In Rakeback To Your Players. They Are Paid ${MONDAY}`,
    ],
    ['a week of cash rake nobody has closed', rake, OPEN_WEEK],
    ['a week of tournament fees nobody has closed', fee, OPEN_WEEK],
    ['a close that started and did not end', rake + run('null'), OPEN_WEEK],
    [
      'prize money',
      `insert into tournament_escrow(tournament_id, prize_balance) values (${event.own}, 10);`,
      '10.00 Chips Are Prize Money Not Paid Yet. Finish Or Cancel The Events That Owe It.',
    ],
    [
      'chips in an old wallet',
      `insert into club_wallets(club_id, chip_balance) values (${OWN}, 7);`,
      '7.00 Chips Are In An Old Club Wallet That This Page Cannot Empty. Ask Support To Move Them First.',
    ],
    [
      'insurance in an old wallet',
      `insert into club_wallets(club_id, insurance_balance) values (${OWN}, 7);`,
      '7.00 Chips Are In An Old Club Wallet That This Page Cannot Empty. Ask Support To Move Them First.',
    ],
    [
      'the accounting being closed',
      `update clubs set settlement_locked = true where id = ${OWN};`,
      "This Week's Accounting Is Being Closed. Try Again When It Is Done.",
    ],
  ])('%s stops it, in a sentence, and the page says the same one first', (_what, owed, why) => {
    const world = `${FRESH} ${given(owed)} ${as(OWNER)}`;
    const said = `select (${empty()}->>'error') || '|' || (select count(*) from chip_ledger)`;
    expect(ask(s, world, said)).toBe(`${why}|0`);
    expect(ask(s, world, `select fn_club_bank_emptying_state(${OWN})->>'reason'`)).toBe(why);
  });

  it('what is paid and closed does not stop it', () => {
    const paid =
      given(`insert into rakeback_periods values (${OWN}, ${PLAYER}, 4, 'paid'), (${OWN}, ${PLAYER}, 4, 'closed');
      ${rake} ${fee} ${run('now()')}`);
    expect(route(s, `${FRESH} ${paid} ${as(OWNER)} select ${empty()};`)).toBe('joined');
  });

  it('only the total the owner read goes: 50 chips minted meanwhile stop it', () => {
    const minted = given(`update clubs set chip_treasury = chip_treasury + 50 where id = ${OWN};`);
    const said = `select (${empty()}->>'error') || '|' || (select count(*) from chip_ledger)`;
    expect(ask(s, `${FRESH} ${minted} ${as(OWNER)}`, said)).toBe(
      'The Total Is Now 100,050.00 Chips, Not 100,000.00. Nothing Was Given Back. Read It Again Before You Confirm.|0'
    );
  });

  it('the same request again is the same answer, and the 30 chips that came since stay', () => {
    const since = given(`update clubs set chip_treasury = 30 where id = ${OWN};`);
    const world = `${FRESH} ${as(OWNER)} select ${empty()}; ${since}`;
    const bank = `(select trim_scale(chip_treasury) from clubs where id = ${OWN})`;
    expect(
      ask(
        s,
        `${world} select ${empty()};`,
        `select ${bank} || '|' || (${empty()}->>'chips_retired')`
      )
    ).toBe('30|100000');
    expect(ask(s, world, `select (${empty('Own Club', 30)}->>'error') || '|' || ${bank}`)).toBe(
      'This Request Was Already Used. Open Club Settings Again|30'
    );
    for (const nothing of [empty('Own Club', 'null'), empty('Own Club', 100000, 'null')])
      expect(ask(s, `${FRESH} ${as(OWNER)}`, `select ${nothing}->>'error'`)).toBe(
        'Open Club Settings Again And Read The Total First'
      );
  });

  it.each([
    ['somebody else', as(PLAYER), undefined, 'Only The Club Owner Can Empty The Club Bank'],
    ['the wrong name', as(OWNER), 'Other', 'The Club Name Confirmation Does Not Match'],
    ['nobody signed in', '', undefined, 'Authentication Required'],
    [
      'a player who still holds chips',
      `${given(`update club_members set chip_balance = 5 where user_id = ${PLAYER};`)} ${as(OWNER)}`,
      undefined,
      'Somebody Still Holds Chips Here.',
    ],
    [
      'a club in a union',
      `${given(`insert into union_clubs(union_id, club_id) values (${UNION}, ${OWN});`)} ${as(OWNER)}`,
      undefined,
      "This Club Is In A Union. Its Bank Belongs To The Union's Games.",
    ],
  ])('%s is refused and nothing moves', (_who, who, name, why) => {
    const said = `select (${empty(name)}->>'error') || '|' || (select chip_treasury from clubs where id = ${OWN}) || '|' || (select count(*) from chip_ledger)`;
    expect(ask(s, `${FRESH} ${who}`, said)).toBe(`${why}|99700|0`);
  });

  it('a jackpot share a player has won and not been paid stops it, and all of it comes back', () => {
    const won = given(`insert into bbj_payouts values (${PLAYER}, 'main');
      insert into bbj_unclaimed_shares select id, ${PLAYER}, 40, null from bbj_pools where club_id = ${OWN};`);
    expect(route(s, `${FRESH} ${won} ${as(OWNER)}`, `perform ${empty()};`)).toBe(
      'A Player Has Won A Jackpot Share That Is Not Paid Yet. Pay It First.'
    );
  });

  /** Committed for real, because the other session must see what the first one did. */
  const atOnce = (first: string, second: string, rest = 'select 1;') => {
    const world = (bank: number, spins: number, jackpot: number) =>
      s.play(
        `begin; ${given(`delete from chip_ledger; delete from ca_mint_ledger; delete from chip_transactions;
          delete from smarter_private.club_bank_emptying_receipts; update club_members set chip_balance = 0 where club_id = ${OWN};
          update clubs set chip_treasury = ${bank}, promo_balance = 0, insurance_balance = 0 where id = ${OWN}; ${pool(spins, spins)}
          update bbj_pools set main_balance = ${jackpot} where club_id = ${OWN};`)} commit;`
      );
    world(99700, 200, 100);
    try {
      const said = s.crossing(first, `begin; ${second} commit;`, rest);
      const left = `select trim_scale(chip_treasury) || ' left, ' || (select coalesce(trim_scale(sum(amount)), 0) from ca_mint_ledger where action = 'burn') || ' retired' from clubs where id = ${OWN}`;
      return { ...said, left: s.play(left) };
    } finally {
      world(0, 0, 0);
    }
  };
  const press = (request = REQUEST) => `${as(OWNER)} select ${empty('Own Club', 100000, request)};`;
  /** The bank hands a player 50 chips, as the cashier does. */
  const send = `select fn_ca_declare_ledger('transfer', 'player_wallet', ${PLAYER}) is null;
    update clubs set chip_treasury = chip_treasury - 50 where id = ${OWN};
    update club_members set chip_balance = chip_balance + 50 where club_id = ${OWN} and user_id = ${PLAYER};`.replace(
    /\s*\n\s*/g,
    ' '
  );

  it('two presses at the same moment retire the chips once, and both are told the same', () => {
    const twice = atOnce(press(), press());
    expect(twice.first).toBe('done');
    expect(twice.second).toMatch(/"replayed": true, "chips_retired": 100000/);
    expect(twice.left).toBe('0 left, 100000 retired');
  });

  it('two requests at the same moment: the second finds another total and retires nothing', () => {
    const two = atOnce(press(), press("'c0000000-0000-4000-8000-000000000002'"));
    expect(two.second).toMatch(/The Total Is Now 0\.00 Chips/);
    expect(two.left).toBe('0 left, 100000 retired');
  });

  it('chips on their way to a player are waited for, and then stop it', () => {
    const paid = atOnce(send, press());
    expect(paid.first).toBe('done');
    expect(paid.second).toMatch(/Somebody Still Holds Chips Here/);
    expect(paid.left).toBe('99650 left, 0 retired');
  });

  it("it takes the club's lane before the club, as every club-wide money door does", () => {
    const lane = atOnce(
      `select fn_ca_lock_settlement_lane_for_club(${OWN});`,
      press(),
      `select 1 from clubs where id = ${OWN} for update;`
    );
    expect(lane.first).toBe('done');
    expect(lane.second).toMatch(/"chips_retired": 100000/);
  });

  it('a break, a session that was signed out and a missing second factor each stop it', () => {
    const answer = (name: string, returns: string, body: string) =>
      `create or replace function ${name}() returns ${returns} language plpgsql as $x$begin ${body} end$x$;`;
    const said = `select (${empty()}->>'error') || '|' || (select count(*) from chip_ledger)`;
    const frozen = answer('fn_platform_frozen', 'boolean', 'return true;');
    expect(ask(s, `${FRESH} ${frozen} ${as(OWNER)}`, said)).toBe(
      'The Platform Is On A Short Break. Try Again In A Few Minutes.|0'
    );
    const gone = answer('fn_caller_session_is_live', 'boolean', 'return false;');
    expect(() => ask(s, `${FRESH} ${gone} ${as(OWNER)}`, said)).toThrow(/SESSION_REVOKED/);
    const factor = answer(
      'fn_ca_require_second_factor',
      'void',
      "raise exception 'SECOND_FACTOR';"
    );
    expect(() => ask(s, `${FRESH} ${factor} ${as(OWNER)}`, said)).toThrow(/SECOND_FACTOR/);
  });

  it('the club stays open and can be filled again if it does not join', () => {
    const after = `${FRESH} ${as(OWNER)} select ${empty()}; ${given(`update clubs set chip_treasury = 500 where id = ${OWN};`)}`;
    expect(route(s, after)).toBe(REFUSED);
    expect(ask(s, after, `select lifecycle_status from clubs where id = ${OWN}`)).toBe('active');
    expect(JOIN).toContain(OWN);
  });

  it('the page is told every amount first, and only the owner is told', () => {
    const state = `select fn_club_bank_emptying_state(${OWN})`;
    expect(JSON.parse(ask(s, `${FRESH} ${as(OWNER)}`, state) ?? '')).toMatchObject({
      applies: true,
      reason: null,
      club_name: 'Own Club',
      bank: 99700,
      spins: 200,
      jackpot: 100,
      total: 100000,
    });
    const held = given(`update club_members set chip_balance = 5 where user_id = ${PLAYER};`);
    expect(JSON.parse(ask(s, `${FRESH} ${held} ${as(OWNER)}`, state) ?? '')).toMatchObject({
      reason: 'Somebody Still Holds Chips Here.',
    });
    const joined = given(`insert into union_clubs(union_id, club_id) values (${UNION}, ${OWN});`);
    expect(JSON.parse(ask(s, `${joined} ${as(OWNER)}`, state) ?? '')).toEqual({ applies: false });
    expect(() => ask(s, `${FRESH} ${as(PLAYER)}`, state)).toThrow(/Only The Club Owner/);
  });
});
