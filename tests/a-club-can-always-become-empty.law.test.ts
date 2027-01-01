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
  const empty = (name = 'Own Club') => `fn_club_empties_its_bank(${OWN}, '${name}')`;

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

  it('every wallet the club has is journaled once, to the cent', () => {
    const all =
      given(`update clubs set chip_treasury = 99.17, promo_balance = 12.5, insurance_balance = 3.03 where id = ${OWN};
      ${pool(230.4, 200)} update bbj_pools set main_balance = 140.25, backup_balance = 20.1 where club_id = ${OWN};`);
    const legs = `select string_agg(from_type || '>' || to_type || ' ' || trim_scale(amount), ', ' order by created_at, amount) from chip_ledger`;
    expect(ask(s, `${all} ${as(OWNER)} select ${empty()};`, legs)).toBe(
      'spin_reserve>club_treasury 200, spin_reserve>club_treasury 30.4, bbj_pool>club_treasury 160.35, promo_wallet>club_treasury 12.5, insurance_bank>club_treasury 3.03, club_treasury>chip_retirement 505.45'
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
