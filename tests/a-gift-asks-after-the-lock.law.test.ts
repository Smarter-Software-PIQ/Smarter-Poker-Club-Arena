/**
 * LAW: A GIFT ASKS AFTER THE LOCK, AND NO DOOR LEAVES A PACK COUNTING DIAMONDS THAT ARE GONE
 * (rulings 1, 4 and 27, 2027-01-01).
 *
 * send_stream_gift asked how many Diamonds may be gifted and then locked the wallets. Two gifts at
 * once both read the same answer, so purchased Diamonds were sent and their pack went on counting.
 * Reward Diamonds that came next read as purchased and won regular chips. Production's own functions
 * are played in two sessions, with the body production had, with the migration, and with whatever
 * later migrations make of it. Then every other door that takes a player's Diamonds is asked the same.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { carriedPast } from './helpers/laterBodies';
import { migrationCorpus } from './helpers/migrationCorpus';
import { PromoStory } from './helpers/promoStory';

const MIGRATION = '_a_gift_asks_after_the_lock.sql';
const fixture = (path: string) => readFileSync(join(__dirname, 'fixtures', path), 'utf8');
const GIFT = "'public.send_stream_gift(uuid,integer,text,text)'::regprocedure";
const STREAM = "'e0000000-0000-4000-8000-000000000001'";

let s: PromoStory;
/** Player `n` of the story world, each used by one case only. */
const u = (n: number) => `lab.u(${n})`;
const last = (said: string) => said.split('\n').at(-1)!;
const hold = (who: number, reward: number, bought: number) =>
  s.play(
    `begin; select lab.reward(${u(who)}, ${reward}) is null; select lab.buy(${u(who)}, ${bought}) is null; commit;`
  );
const gift = (from: number, amount: number, ref: string, stream = STREAM) =>
  `select lab.act(${u(from)}); select coalesce(r ->> 'code', r ->> 'error', 'sent') from send_stream_gift(${stream}, ${amount}, null, '${ref}') r;`;
/** Two gifts at the same moment: the second is asked while the first is paid and not committed. */
const atOnce = (first: string, second: string) => {
  const said = s.crossing(first, `begin; ${second} commit;`, 'select 1;');
  return [said.first, said.second.split('\n').at(-2)];
};
const seen = (who: number) =>
  last(s.play(`select format('wallet %s, pack %s', lab.dia(${u(who)}), lab.lots(${u(who)}));`));
const mint = (who: number, amount: number, op: string) =>
  s.play(
    `begin; select lab.act(null); select fn_ca_mint('diamonds', 'player', ${u(who)}, ${amount}, 'A reward given to the player', '${op}', 'promotional'); commit;`
  );
/** A Diamond Spin of 100 that wins one chip: how that chip is split. */
const spin = (who: number) =>
  JSON.parse(
    last(
      s.play(
        `begin; select lab.fund(1e6, 0, 0); select lab.act(${u(who)}); create temp table won as select lab.spin(${u(who)}, 100, 2) -> 'prize_split' as w; commit; select w from won;`
      )
    )
  );
const body = () => s.play(`select pg_get_functiondef(${GIFT});`);

beforeAll(() => {
  s = PromoStory.empty();
  for (const file of ['production-2026-12-31.sql', 'world.sql', 'play.sql'])
    s.play(fixture(`diamond-prize-splits/${file}`));
  s.migrate('_chips_follow_the_diamonds_that_paid_for_them.sql');
  s.play(fixture('stream-gift/production-2027-01-01.sql'));
  s.play(`set session_replication_role = replica;
    insert into live_streams(id, broadcaster_id, status) values (${STREAM}, ${u(6)}, 'live'),
      ('e0000000-0000-4000-8000-000000000002', ${u(12)}, 'live'), ('e0000000-0000-4000-8000-000000000003', ${u(13)}, 'live');`);
}, 300_000);
afterAll(() => s?.stop());

describe('two gifts at the same moment', () => {
  it("the fault, with production's own body: both were sent and reward Diamonds won regular chips", () => {
    expect(s.play(`select md5(pg_get_functiondef(${GIFT}));`)).toBe(
      '25475bbc6f79c3ddca5bb44a90b58d59'
    );
    hold(5, 100, 100);
    expect(atOnce(gift(5, 100, 'old-1'), gift(5, 100, 'old-2'))).toEqual(['done', 'sent']);
    expect(seen(5)).toBe('wallet 0, pack 100');
    mint(5, 100, 'law-old');
    expect(spin(5)).toMatchObject({ regular: 1, restricted: 0, purchased_used: 100 });
  }, 120_000);

  describe('now, and with whatever later migrations make of it', () => {
    beforeAll(() => {
      s.migrate(MIGRATION);
      const version = migrationCorpus()
        .find((m) => m.name.endsWith(MIGRATION))!
        .name.slice(0, 14);
      const now = carriedPast(version, 'send_stream_gift', body());
      if (now !== body()) s.play(`${now};`);
    }, 60_000);

    it('the second is refused, and the reward Diamonds that come next win promo chips', () => {
      hold(7, 100, 100);
      expect(atOnce(gift(7, 100, 'new-1'), gift(7, 100, 'new-2'))).toEqual([
        'done',
        'purchased_diamonds_not_giftable',
      ]);
      expect(seen(7)).toBe('wallet 100, pack 100');
      mint(7, 100, 'law-new');
      // The purchased hundred pays for something else first, so the reward hundred pays for the spin.
      s.play(`begin; select lab.stake(${u(7)}, 100, 'pvp_stake', 'law-new-stake'); commit;`);
      expect(seen(7)).toBe('wallet 100, pack 0');
      expect(spin(7)).toMatchObject({ regular: 0, restricted: 1, reward_used: 100 });
    }, 120_000);

    it('one reference sent twice at once is one gift, and the other is told it is a repeat', () => {
      hold(8, 300, 0);
      expect(atOnce(gift(8, 100, 'same'), gift(8, 100, 'same'))).toEqual([
        'done',
        'Duplicate reference_id',
      ]);
      expect(seen(8)).toBe('wallet 200, pack 0');
    });

    it('the sending limit counts the gift that has just been sent', () => {
      hold(9, 4000, 0);
      expect(atOnce(gift(9, 1500, 'cap-1'), gift(9, 1500, 'cap-2'))).toEqual(['done', 'burst_cap']);
      expect(seen(9)).toBe('wallet 2500, pack 0');
    });

    it('two players who gift each other at once both succeed', () => {
      hold(12, 100, 0);
      hold(13, 100, 0);
      const [to13, to12] = [3, 2].map((n) => `'e0000000-0000-4000-8000-00000000000${n}'`);
      expect(atOnce(gift(12, 40, 'swap-1', to13), gift(13, 10, 'swap-2', to12))).toEqual([
        'done',
        'sent',
      ]);
      expect([seen(12), seen(13)]).toEqual(['wallet 70, pack 0', 'wallet 130, pack 0']);
    });
  });
});

describe('every other door that takes Diamonds from a wallet', () => {
  const debit = (who: number) =>
    `select lab.act(null); select deduct_diamonds(${u(who)}, 350::bigint, 'law', 'law', null, '{}'::jsonb, 'law-debit-${who}', 0) ->> 'success';`;
  const stake = (who: number) =>
    `select lab.stake(${u(who)}, 350, 'pvp_stake', 'law-stake-${who}');`;
  const send = (who: number, ref: string) =>
    `select lab.act(${u(who)}); select coalesce(r ->> 'code', 'sent') from send_wallet_diamond_transfer(${u(6)}, 100, null, 'law-transfer-${ref}') r;`;

  it.each([
    ['deduct_diamonds', 14, debit],
    ['add_diamonds_to_balance, taking', 15, stake],
  ])('%s leaves no pack counting more than the wallet', (_door, who, take) => {
    hold(who, 100, 300);
    s.play(`begin; ${take(who)} commit;`);
    expect(seen(who)).toBe('wallet 50, pack 0');
  });

  it('a card refund of a pack that is partly spent', () => {
    s.play(
      `begin; select lab.buy(${u(16)}, 300, '${'f'.repeat(8)}-0000-4000-8000-000000000001') is null; select lab.reward(${u(16)}, 50) is null; commit;
       begin; ${stake(16).replace('350', '200')} commit;
       begin; select lab.cardback('${'f'.repeat(8)}-0000-4000-8000-000000000001'); commit;`
    );
    expect(seen(16)).toBe('wallet 0, pack 0');
  });

  it('a friend transfer: two at once, and the second finds only purchased Diamonds', () => {
    hold(17, 100, 100);
    s.play(`set session_replication_role = replica;
      insert into friendships(user_id, friend_id, status) values (${u(17)}, ${u(6)}, 'accepted');`);
    expect(atOnce(send(17, 'number-one'), send(17, 'number-two'))).toEqual([
      'done',
      'insufficient_transferable_diamonds',
    ]);
    expect(seen(17)).toBe('wallet 100, pack 100');
  });

  it('a seat and a top-up in the Diamond arena hold what they take from a pack', () => {
    hold(18, 100, 300);
    s.play(`begin; select lab.sit(${u(18)}, 150) is null; commit;`);
    expect(seen(18)).toBe('wallet 250, pack 150');
    hold(19, 100, 300);
    s.play(
      `begin; create temp table c as select lab.live(lab.sit(${u(19)}, 150)) as id; select lab.topup(id, 200) from c; commit;`
    );
    expect(seen(19)).toBe('wallet 50, pack 0');
  });
});

describe('a new door cannot forget', () => {
  /**
   * Each function of the migrations, as the newest one that defines it writes it. A file that edits a
   * function in place is not read here: the cases above play the doors themselves.
   */
  const newest = () => {
    const bodies = new Map<string, string>();
    for (const { sql } of migrationCorpus()) {
      for (const m of sql.matchAll(
        /^(?:CREATE (?:OR REPLACE )?FUNCTION (?:public|smarter_private)\.(\w+)\s*\([\s\S]*?\bAS\s+(\$\w*\$)([\s\S]*?)\2|DROP FUNCTION (?:IF EXISTS )?(?:public|smarter_private)\.(\w+))/gim
      ))
        if (m[1]) bodies.set(m[1], m[3]);
        else bodies.delete(m[4]);
    }
    return bodies;
  };
  const code = (sql: string) => sql.replace(/--[^\n]*|\/\*[\s\S]*?\*\//g, '');
  /** `UPDATE profiles SET ... diamonds = ... - ...`: a wallet goes down. */
  const TAKES =
    /\bUPDATE\s+(?:ONLY\s+)?(?:public\.)?profiles\b[^;]*?\bSET\b[^;]*?\b(?:diamonds|diamond_balance)\s*=[^;=]*?-[^;]*;/i;
  const LOCKS = /\bFROM\s+(?:public\.)?profiles\b[^;]*?\bFOR\s+(?:NO\s+KEY\s+)?UPDATE\b/i;
  const ASKS = /fn_ca_giftable_balance\s*\(|fn_ca_purchased_diamonds\s*\(|diamond_purchase_lots\b/i;
  const TELLS =
    /fn_ca_(?:clip|take|consume)_purchase_lots\s*\(|\bUPDATE\s+(?:public\.)?diamond_purchase_lots\b/i;

  /** What is wrong with a door, or nothing. */
  const fault = (body: string): string | null => {
    const text = code(body);
    const [locks, asks] = [text.search(LOCKS), text.search(ASKS)];
    if (!TAKES.test(text) && !/fn_ca_giftable_balance\s*\(/i.test(text)) return null;
    if (locks < 0) return 'takes Diamonds without locking the wallet first';
    if (asks >= 0 && asks < locks) return 'asks about the packs before it holds the wallet';
    // send_wallet_diamond_transfer sends only what is over the whole of the packs, so they stay true.
    const over = /-\s*v_collateral\s*<\s*p_amount/i.test(text);
    return TELLS.test(text) || over ? null : 'takes Diamonds and does not tell the packs';
  };

  it('sees the gift as it was, and a door that forgets either step', () => {
    const before = fixture('stream-gift/production-2027-01-01.sql');
    expect(fault(before)).toBe('asks about the packs before it holds the wallet');
    const take = 'UPDATE public.profiles SET diamonds = diamonds - 5 WHERE id = p_user;';
    expect(fault(take)).toBe('takes Diamonds without locking the wallet first');
    const lock = 'PERFORM 1 FROM public.profiles WHERE id = p_user FOR UPDATE;';
    expect(fault(`${lock} ${take}`)).toBe('takes Diamonds and does not tell the packs');
    expect(fault(`${lock} ${take} -- fn_ca_clip_purchase_lots(p_user)`)).toBe(
      'takes Diamonds and does not tell the packs'
    );
    expect(fault(`${lock} ${take} PERFORM public.fn_ca_clip_purchase_lots(p_user);`)).toBeNull();
    expect(
      fault(`UPDATE public.profiles SET diamonds = diamonds + 5 WHERE id = p_user;`)
    ).toBeNull();
  });

  it('every function of the migrations that takes Diamonds locks, then asks, then tells the packs', () => {
    const bodies = newest();
    const doors = [...bodies].filter(([, b]) => TAKES.test(code(b))).map(([name]) => name);
    // The scan must go on finding the doors that are known, or it has gone blind.
    for (const known of [
      'send_stream_gift',
      'deduct_diamonds',
      'fn_poker_diamond_reserve',
      'fn_ca_burn',
    ])
      expect(doors, known).toContain(known);
    const faults = [...bodies]
      .map(([name, b]) => [name, fault(b)] as const)
      // #15660 (20270101073551) closes this one. Take the exception out once it is merged.
      .filter(([name, why]) => why && name !== 'fn_ca_burn');
    expect(faults).toEqual([]);
  });
});
