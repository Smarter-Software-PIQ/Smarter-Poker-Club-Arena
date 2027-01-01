/**
 * LAW: TURNING SPINS OFF GIVES A CLUB ON ITS OWN ITS WHOLE POOL (Ruling 27, rule 11, 2027-01-01).
 *
 * A club joins a union with nothing left in it, and its Spins pool counts. Turning Spins off gave the
 * seed back only, and only when the pool still covered all of it, so what Spins had won could never
 * leave the pool. Production's own functions and journal are played on bare tables, as they were and
 * as they are. Every chip that moves is in the journal once.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PromoStory } from './helpers/promoStory';
import { ask, MEMBER_CLUB, OWN, OWNER, UNION, unionFence } from './helpers/unionFence';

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
