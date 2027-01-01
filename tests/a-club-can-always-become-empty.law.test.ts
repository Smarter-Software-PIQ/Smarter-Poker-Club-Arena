/**
 * LAW: A CLUB IN NO UNION CAN ALWAYS BECOME EMPTY (Ruling 27, rule 11, 2027-01-01).
 *
 * A club joins a union with nothing left in it, and every new club opens with 100,000 chips: most in
 * its bank, a little in its jackpot and its Spins pool. Turning Spins off gave the seed back only,
 * and nothing but closing the club gave up the rest, so no fresh club could ever join.
 *
 * Turning Spins off now gives such a club its whole pool, and its owner can give the club's own
 * chips back to the Mint. Production's own functions and journal are played on bare tables, as they
 * were and as they are. Every chip that moves is in the journal once.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PromoStory } from './helpers/promoStory';
import {
  ask,
  JOIN,
  MEMBER_CLUB,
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

/** Chips put where they are before the case begins, with nothing in the journal. */
const given = (chips: string) =>
  `set local session_replication_role = replica; ${chips} set local session_replication_role = origin;`;
const pool = (
  balance: number,
  seed: number,
  wallet = "'chip_treasury'",
  club = OWN
) => `insert into spin_bonus_pools(club_id, owner_kind, balance, seeded_amount, seed_source_wallet, is_active)
  values (${club}, 'club', ${balance}, ${seed}, ${wallet}, true)
  on conflict (club_id) do update set balance = excluded.balance, seeded_amount = excluded.seeded_amount,
    seed_source_wallet = excluded.seed_source_wallet, is_active = true;`;
/** Pool, still owed, main bank, promo, and what the journal says left the pool. */
const SEEN = `select format('%s|%s|%s|%s|%s', p.balance, p.seeded_amount, c.chip_treasury, c.promo_balance,
    (select coalesce(sum(amount), 0) from chip_ledger where from_type = 'spin_reserve'))
  from spin_bonus_pools p join clubs c on c.id = p.club_id where p.club_id = ${OWN}`;
const off = (chips: string) => `${given(chips)} select fn_spin_deactivate(${OWN}, ${OWNER});`;

describe('turning Spins off', () => {
  it.each([
    /* name, pool, owed, wallet, as it was, as it is */
    [
      'won 1,050.40',
      1250.4,
      200,
      "'chip_treasury'",
      '1050.40|0|200|0|200.00',
      '0.00|0|1250.40|0|1250.40',
    ],
    ['lost a little', 198.8, 200, "'chip_treasury'", '198.8|200|0|0|0', '0.0|0|198.8|0|198.8'],
    ['owes nothing and holds winnings', 75, 0, 'null', '75|0|0|0|0', '0|0|75|0|75'],
    ['was seeded from promo', 230, 200, "'promo_balance'", '30|0|0|200|200', '0|0|30|200|230'],
  ])('a pool that %s comes home whole', (_what, balance, seed, wallet, was, is) => {
    const num = (line?: string) => line?.split('|').map(Number);
    expect(num(ask(then, off(pool(balance, seed, wallet)), SEEN))).toEqual(num(was));
    expect(num(ask(s, off(pool(balance, seed, wallet)), SEEN))).toEqual(num(is));
  });

  it('a pool with a Spin running keeps its chips until the Spin ends', () => {
    const live = `insert into tournaments(id, club_id, tournament_type, status) values (gen_random_uuid(), ${OWN}, 'SPIN', 'RUNNING');`;
    expect(ask(s, off(pool(1250, 200) + live), SEEN)).toBe('1250|200|0|0|0');
    const again = `${off(pool(1250, 200) + live)} update tournaments set status = 'COMPLETED' where tournament_type = 'SPIN'; select fn_spin_deactivate(${OWN}, ${OWNER});`;
    expect(ask(s, again, SEEN)).toBe('0|0|1250|0|1250');
  });

  it("a union's pool is as it was: the seed comes back, the winnings stay", () => {
    const union = `${given(
      pool(1250, 200, "'chip_balance'", UNION) +
        `insert into union_wallets(union_id) values (${UNION});`
    )} select fn_spin_deactivate(${MEMBER_CLUB}, ${OWNER});`;
    const seen = `select p.balance || '|' || w.chip_balance from spin_bonus_pools p join union_wallets w on w.union_id = p.club_id where p.club_id = ${UNION}`;
    expect(ask(then, union, seen)).toBe('1050|200');
    expect(ask(s, union, seen)).toBe('1050|200');
  });
});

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
    const after = `${FRESH} ${as(OWNER)} select ${empty()}; update clubs set chip_treasury = 500 where id = ${OWN};`;
    expect(route(s, after)).toBe(REFUSED);
    expect(ask(s, after, `select lifecycle_status from clubs where id = ${OWN}`)).toBe('active');
    expect(JOIN).toContain(OWN);
  });
});
