/**
 * LAW: TURNING SPINS OFF GIVES A CLUB ON ITS OWN ITS WHOLE POOL (Ruling 27, rule 11, 2027-01-01).
 *
 * A club joins a union with nothing left in it, and its Spins pool counts. Turning Spins off gave the
 * seed back only, and only when the pool still covered all of it, so what Spins had won could never
 * leave the pool. Production's own functions and journal are played on bare tables, as they were and
 * as they are. Every chip that moves is in the journal once.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newestFunction } from './helpers/promoRulesToday';
import type { PromoStory } from './helpers/promoStory';
import {
  ask,
  given,
  MEMBER_CLUB,
  OTHER_CLUB,
  OWN,
  OWNER,
  productionBodies,
  UNION,
  unionFence,
  WAITING,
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
  ])('a pool that %s comes home whole', (_what, balance, seed, wallet, was, is) => {
    const num = (line?: string) => line?.split('|').map(Number);
    expect(num(ask(then, off(pool(balance, seed, wallet)), SEEN))).toEqual(num(was));
    expect(num(ask(s, off(pool(balance, seed, wallet)), SEEN))).toEqual(num(is));
  });

  it('a seed from promo goes back to promo, and the ledger says so', () => {
    const promo = off(pool(230, 200, "'promo_balance'"));
    // The journal row named the club bank, so the ledger check refused the whole command.
    expect(() => ask(then, promo, SEEN)).toThrow(
      /balance_moved_without_its_ledger_row account=promo_wallet/
    );
    expect(ask(s, promo, SEEN)).toBe('0|0|30|200|230');
  });

  /** The engine keeps about eight Spins open for a club, with nobody in them. */
  const waiting = (n: number, status = 'REGISTERING') =>
    `insert into tournaments(id, club_id, tournament_type, status) select gen_random_uuid(), ${OWN}, 'SPIN', '${status}' from generate_series(1, ${n});`;
  const entered = `insert into tournament_players(tournament_id, user_id) select id, ${OWNER} from tournaments where tournament_type = 'SPIN' and status = 'REGISTERING' order by id limit 1;`;
  const LEFT = `select count(*) from tournaments where tournament_type = 'SPIN' and status <> 'CANCELLED'`;

  it('the Spins nobody has entered are closed first, and counted as running before', () => {
    expect(ask(then, off(pool(200, 200) + waiting(8)), SEEN)).toBe('200|200|0|0|0');
    expect(ask(s, off(pool(200, 200) + waiting(8)), SEEN)).toBe('0|0|200|0|200');
    expect(ask(s, off(pool(200, 200) + waiting(8)), LEFT)).toBe('0');
  });

  it('the command the page sends does the same, once', () => {
    const command = `fn_spin_owner_command('${'c'.repeat(8)}-0000-4000-8000-000000000001', ${OWN}, ${OWN}, ${OWNER}, 'deactivate')`;
    const setup = given(pool(200, 200) + waiting(8));
    expect(ask(s, `${setup} select ${command}; select ${command};`, SEEN)).toBe('0|0|200|0|200');
  });

  /** The command and another session at the same moment, on one club with a pool of 200 and no games. */
  const crossed = (first: string, rest: string, body: string, club = '') => {
    s.play(body);
    try {
      s.play(
        `begin; ${given(
          `delete from tournaments; delete from tournament_players; delete from chip_ledger;
           delete from smarter_private.spin_owner_command_receipts;
           update clubs set chip_treasury = 0, promo_balance = 0, insurance_balance = 0 where id = ${OWN}; ${club} ${pool(200, 200)}`
        )} commit;`
      );
      const command = `select fn_spin_owner_command('${'d'.repeat(8)}-0000-4000-8000-000000000001', ${OWN}, ${OWN}, ${OWNER}, 'deactivate')`;
      return s.crossing(first, command, rest);
    } finally {
      s.play(newestFunction('public.fn_spin_owner_command'));
      s.play(
        `begin; ${given(`delete from chip_ledger; delete from smarter_private.spin_owner_command_receipts; update clubs set chip_treasury = 0 where id = ${OWN};`)} commit;`
      );
    }
  };
  const before = () =>
    productionBodies().find((f) => f.name === 'fn_spin_owner_command')!.body +
    (productionBodies()
      .find((f) => f.name === 'fn_spin_owner_command')!
      .body.trimEnd()
      .endsWith(';')
      ? ''
      : ';');
  const POOL = `select 1 from spin_bonus_pools where club_id = ${OWN} for update;`;

  it.each([
    [
      'a union join, which holds the lane and the club and then wants the pool',
      `select fn_ca_lock_settlement_lane_for_club(${OWN}); select 1 from clubs where id = ${OWN} for update;`,
    ],
    [
      'a new game, which holds the key of the club and then wants the pool',
      `select 1 from clubs where id = ${OWN} for key share;`,
    ],
  ])('the command never refuses %s', (_who, holds) => {
    expect(crossed(holds, POOL, before()).first, 'the command as it was').toMatch(
      /deadlock detected/
    );
    const now = crossed(holds, POOL, newestFunction('public.fn_spin_owner_command'));
    expect(now.first).toBe('done');
    expect(now.second).toMatch(/"ok": true[\s\S]*done$/);
  });

  it('a Spin with a player in it is not touched, and the pool waits for it', () => {
    for (const games of [waiting(3) + entered, waiting(2) + waiting(1, 'RUNNING')]) {
      expect(ask(s, off(pool(1250, 200) + games), SEEN)).toBe('1250|200|0|0|0');
      expect(ask(s, off(pool(1250, 200) + games), LEFT)).toBe('1');
    }
  });

  it("a union's pool is as it was: the seed comes back, the winnings and the games stay", () => {
    const union = (wallet: string) =>
      `${given(
        pool(1250, 200, `'${wallet}'`, UNION) +
          `insert into union_wallets(union_id) values (${UNION});`
      )} select fn_spin_deactivate(${MEMBER_CLUB}, ${OWNER});`;
    const seen = (wallet: string) =>
      `select p.balance || '|' || w.${wallet} from spin_bonus_pools p join union_wallets w on w.union_id = p.club_id where p.club_id = ${UNION}`;
    expect(ask(then, union('chip_balance'), seen('chip_balance'))).toBe('1050|200');
    expect(ask(s, union('chip_balance'), seen('chip_balance'))).toBe('1050|200');
    // Its promo wallet is another account than its bank, and was refused the same way.
    expect(() => ask(then, union('promo_wallet'), seen('promo_wallet'))).toThrow(/REFUSED/);
    expect(ask(s, union('promo_wallet'), seen('promo_wallet'))).toBe('1050|200');
    const games = given(
      `insert into tournaments(id, club_id, tournament_type, status) values (gen_random_uuid(), ${MEMBER_CLUB}, 'SPIN', 'REGISTERING');`
    );
    expect(ask(s, games + union('chip_balance'), LEFT)).toBe('1');
    expect(ask(s, games + union('chip_balance'), seen('chip_balance'))).toBe('1250|0');
  });

  /** Committed for real, because the pool comes home when the finished game commits. */
  const finish = (club: string, before = '', on = s) => {
    on.play(
      `begin; ${given(
        `${before} delete from tournaments; delete from tournament_players;
       update clubs set chip_treasury = 0, promo_balance = 0 where id = ${OWN};
       delete from chip_ledger; ${pool(1250, 200)} ${waiting(1, 'RUNNING')} ${waiting(1, 'RUNNING')}`
      )} commit;`
    );
    on.play(`begin; select fn_spin_deactivate(${OWN}, ${OWNER}); commit;`);
    const one = `update tournaments set status = 'COMPLETED' where id = (select id from tournaments where club_id = ${club} and status = 'RUNNING' order by id limit 1);`;
    const pools = () => on.play(SEEN);
    const halfway = (on.play(`begin; ${one} commit;`), pools());
    on.play(`begin; ${one} commit;`);
    return [halfway, pools()];
  };

  it('a waiting pool comes home by itself when the last Spin ends, and not before', () => {
    expect(finish(OWN)).toEqual(['1250|200|0|0|0', '0|0|1250|0|1250']);
  });

  it("a return the ledger refuses undoes only itself: the players' game stays finished", () => {
    const real = newestFunction('smarter_private.spin_pool_goes_home');
    s.play(real.replace("ELSE 'club_treasury' END,", "ELSE 'promo_wallet' END,"));
    try {
      expect(finish(OWN)).toEqual(['1250|200|0|0|0', '1250|200|0|0|0']);
      expect(s.play(`select count(*) from tournaments where status = 'COMPLETED'`)).toBe('2');
      // The owner and the staff are both told. Until then it was one line in a log.
      expect(s.play(`select user_id || '|' || message from notifications`)).toBe(
        `${OWNER.slice(1, 37)}|1,250.00 Chips Are Still In Your Spins Wallet After Your Last Spin Ended. They Are Safe, And Our Team Has Been Told. We Keep Trying. You Can Also Turn Spins On And Off Again In Club Settings.`
      );
      expect(s.play(`select severity || '|' || source from financial_alerts`)).toBe(
        'critical|spin_waiting_pool'
      );
    } finally {
      s.play('delete from notifications; delete from financial_alerts;');
      s.play(real);
    }
  });

  /** Production's row: nobody waits over half an hour for a third player. */
  const SWEEP = `select fn_spin_expire_unfilled(50)->>'pools_returned'`;
  it.each(['55P03', '40P01', '40001'])(
    'a busy moment (%s) ends the game, alarms nobody, and the sweep brings the pool home',
    (state) => {
      const real = newestFunction('smarter_private.spin_pool_goes_home');
      // Busy only once the last Spin is over, which is when the pool is asked for.
      s.play(
        real.replace(
          '  v_wallet := v_pool.seed_source_wallet;',
          `  IF v_live = 0 THEN RAISE EXCEPTION USING ERRCODE = '${state}'; END IF;\n$&`
        )
      );
      try {
        expect(finish(OWN)).toEqual(['1250|200|0|0|0', '1250|200|0|0|0']);
        expect(s.play(`select count(*) from tournaments where status = 'COMPLETED'`)).toBe('2');
        expect(s.play(SWEEP)).toBe('0');
        expect(
          s.play(
            'select (select count(*) from financial_alerts) + (select count(*) from notifications)'
          )
        ).toBe('0');
      } finally {
        s.play(real);
      }
      expect(s.play(SWEEP)).toBe('1');
      expect(s.play(SEEN)).toBe('0|0|1250|0|1250');
      expect(s.play(SWEEP)).toBe('0');
    }
  );

  it('a real refusal is told once, however often the sweep asks, and closes itself when the pool is home', () => {
    const real = newestFunction('smarter_private.spin_pool_goes_home');
    s.play(real.replace("ELSE 'club_treasury' END,", "ELSE 'promo_wallet' END,"));
    const told = () =>
      s.play(`select (select count(*) from financial_alerts where not resolved) || '|' ||
      (select count(*) from notifications)`);
    try {
      finish(OWN);
      for (let pass = 0; pass < 3; pass++) expect(s.play(SWEEP)).toBe('0');
      expect(told()).toBe('1|1');
    } finally {
      s.play(real);
    }
    expect(s.play(SWEEP)).toBe('1');
    expect(told()).toBe('0|1');
    s.play('delete from notifications; delete from financial_alerts;');
  });

  it('the sweep that asks again is the one the engine runs', () => {
    expect(readFileSync(join(__dirname, '../server/src/GameServer.ts'), 'utf8')).toMatch(
      /10 \* 60 \* 1000\)[\s\S]{0,300}rpc\('fn_spin_expire_unfilled'/
    );
  });

  it('a last Spin that ended before the trigger was installed: its pool comes home with the install', () => {
    const early = unionFence('before the last Spins migration');
    try {
      // Both Spins end, and nothing brings the pool home: this is the gap between the two installs.
      expect(finish(OWN, '', early)).toEqual(['1250|200|0|0|0', '1250|200|0|0|0']);
      early.migrate(WAITING);
      expect(early.play(SEEN)).toBe('0|0|1250|0|1250');
      expect(early.play('select count(*) from financial_alerts')).toBe('0');
    } finally {
      early.stop();
    }
  }, 180_000);

  it('the install leaves a pool whose Spin is still played, and one whose Spins are on', () => {
    const early = unionFence('before the last Spins migration');
    try {
      early.play(
        `begin; ${given(`${pool(1250, 200)} ${waiting(1, 'RUNNING')}`)} select fn_spin_deactivate(${OWN}, ${OWNER}); commit;
         begin; ${given(pool(500, 200, "'chip_treasury'", OTHER_CLUB))} commit;`
      );
      early.migrate(WAITING);
      expect(early.play(SEEN)).toBe('1250|200|0|0|0');
      expect(early.play(`select balance from spin_bonus_pools where club_id = ${OTHER_CLUB}`)).toBe(
        '500'
      );
    } finally {
      early.stop();
    }
  }, 180_000);
});
