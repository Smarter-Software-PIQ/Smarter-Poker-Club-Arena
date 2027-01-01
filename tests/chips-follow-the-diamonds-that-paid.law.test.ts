/**
 * LAW: CHIPS FOLLOW THE DIAMONDS THAT PAID FOR THEM (Ruling 27, 2026-12-31).
 *
 * Purchased Diamonds win regular chips and every other Diamond wins promo chips, each in the
 * share it paid. The promo part is rounded up to the cent over the whole prize or the whole game,
 * whichever bank paid it, and is exactly what the play-through record holds.
 *
 * Every spin, game, claim, refund and conversion here runs through production's own functions
 * (tests/fixtures/diamond-prize-splits). The same cases are played before the migration, where
 * they show what was wrong, and after it, where all of them hold.
 *
 * The random play is the same one every time, so it cannot fail a change that did not cause it. Set SPLIT_SEED
 * (1 to 10000) for another play and SPLIT_SPINS for more than the default number of random spins. 6,515 spins among 20,000
 * movements were played with no difference on a copy of production's functions when this was written.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { carryForward } from './helpers/carryForward';
import { migrationCorpus } from './helpers/migrationCorpus';
import { newestFunction } from './helpers/promoRulesToday';
import { PromoStory } from './helpers/promoStory';

const MIGRATION = '_chips_follow_the_diamonds_that_paid_for_them.sql';
/** One seed plays one play, step for step, so a failure names what repeats it. */
const SEED = Number(process.env.SPLIT_SEED ?? 1);
const fixture = (name: string) =>
  readFileSync(join(__dirname, 'fixtures', 'diamond-prize-splits', name), 'utf8');

/**
 * The Diamond house, out of the migrations that made it. When the games' owner runs short, a prize of
 * Diamonds is covered from here, a path the read of production in this folder did not run.
 */
const diamondHouse = () => {
  const created = (table: string) => {
    const found = migrationCorpus()
      .map((m) =>
        m.sql.match(new RegExp(`CREATE TABLE (?:IF NOT EXISTS )?${table} \\([\\s\\S]*?\\n\\);`))
      )
      .find(Boolean);
    if (!found) throw new Error(`${table} has no migration`);
    return found[0];
  };
  return [
    created('public.ca_diamond_house'),
    'INSERT INTO public.ca_diamond_house (id) VALUES (1);',
    created('public.ca_diamond_house_earmarks'),
    newestFunction('public.fn_ca_diamond_earmarks_open'),
    newestFunction('public.fn_ca_diamond_house_available'),
    newestFunction('public.fn_wheel_house_diamond_leg'),
  ].join('\n');
};

let s: PromoStory;
let before: Map<string, string>;
let after: Map<string, string>;
let settledBefore: string[];

/** Each case's own line, by its name. */
const play = () =>
  new Map(
    s
      .play(fixture('cases.sql'))
      .split('\n')
      .filter((line) => /^(PASS|FAIL) /.test(line))
      .map((line) => [line.slice(5).split(':')[0], line] as const)
  );

/**
 * A pack of 500 is spent and then refunded by card, so the player owes 500. A pack of 800 is bought
 * through production's own card settlement and pays that debt. Then 100 reward Diamonds arrive.
 */
const settle = () =>
  s
    .play(
      `begin; select lab.buy(lab.u(5), 500, '00000000-0000-4000-8000-0000000000aa') is null;
       select lab.stake(lab.u(5), 500, 'pvp_stake', 'law-settle'); select lab.cardback('00000000-0000-4000-8000-0000000000aa');
       insert into diamond_purchases(id, user_id, package_name, diamonds_amount, bonus_diamonds, price_usd, status)
         values ('00000000-0000-4000-8000-0000000000ab', lab.u(5), 'lab', 800, 0, 8, 'pending');
       select lab.act(null);
       select 'seen ' || (settle_diamond_card_purchase_atomic('00000000-0000-4000-8000-0000000000ab', 'cs_live_law', 'pi_law') ->> 'success');
       select format('seen %s in the wallet, %s in packs', lab.dia(lab.u(5)), lab.lots(lab.u(5)));
       select fn_ca_mint('diamonds', 'player', lab.u(5), 100, 'A reward given to the player', 'law-settle-mint', 'promotional') is null;
       select format('seen %s in the wallet, %s in packs', lab.dia(lab.u(5)), lab.lots(lab.u(5))); rollback;`
    )
    .split('\n')
    .filter((line) => line.startsWith('seen '))
    .map((line) => line.slice(5));

beforeAll(() => {
  s = PromoStory.empty();
  s.play(fixture('production-2026-12-31.sql'));
  s.play(diamondHouse());
  for (const file of ['world.sql', 'play.sql']) s.play(fixture(file));
  // The price of a pack and the alert of a paid checkout are not what is played here.
  s.play(`create schema if not exists smarter_private;
    create function smarter_private.diamond_pack_decide(uuid, boolean) returns jsonb language sql as $$select '{"bonus": 0}'::jsonb$$;
    create function smarter_private.resolve_paid_stripe_checkout_alert(text) returns void language sql as 'select';`);
  before = play();
  settledBefore = settle();
  s.migrate(MIGRATION);
  // What later migrations make of these functions is played too, so none can take the ruling out.
  carryForward(s, MIGRATION);
  after = play();
  for (const file of ['random.sql', 'sequences.sql']) s.play(fixture(file));
}, 600_000);
afterAll(() => s?.stop());

describe('a chip prize is split by the Diamonds that paid', () => {
  /** Wrong under the December 30 rule, and right now. */
  const CHANGED = [
    'wheel 1000+500',
    'wheel 500+1000',
    'wheel exact half',
    'wheel 1 purchased in 1000',
    'wheel 1 reward in 1000',
    'wheel prize under 1 chip',
    'several banks 1000+500',
    'several banks all reward',
    'club bank pays an all reward prize',
    'plinko 1000+500',
    'crash 1000+500',
    'donkey cross 1000+500',
    'mines 1000+500',
    'super crash 700+1300',
    'plinko drop by drop 10+90',
    'plinko drop by drop 700+300',
    'plinko drop all 700+300',
    'waited prize claimed twice',
    'replayed request',
    'conversion covered by rewards',
    'conversion not covered by rewards',
    'refunded entry',
    'refunded twice',
    'tournament entry returned',
    'card refund after a mixed spin',
    'a refund of a spent pack leaves no purchased Diamonds behind',
    'failed lot write claims nothing',
    'arena held',
    'a purchase that paid the debt of a refund',
    'a dispute won after Diamonds were spent',
    'a hand lost with Diamonds whose pack was refunded',
    'a club shop item refunded, asked twice',
    'merchandise refunded, asked twice',
    'club Diamond Costs refunded after their pack was',
    'a mixed spin with no such promise',
    'a Plinko game half dropped at install, promised regular chips',
    'a Plinko game half dropped at install, no promise',
    'a prize with no split row is a leak',
    'the split tables are written by their functions only',
  ];
  /** Right before, and still right. */
  const KEPT = [
    'wheel all purchased',
    'wheel all reward',
    'welcome with 1000 purchased in the wallet',
    'daily with 1000 purchased still in the wallet',
    'plinko all purchased drop by drop',
    'reward kind vip_daily',
    'reward kind vip_stipend',
    'reward kind vip_membership',
    'gift received',
    'won cards',
    'unproven refund is reward',
    'frozen Diamonds are neither purchased available nor giftable',
    'an arena seat left gives back what it took',
    'an arena seat left gives back its purchased part only',
    'an arena seat left after the rest was spent',
    'an arena seat left after its pack was refunded',
    'a stake returned after its pack was refunded, another pack paid',
    'a stake returned after its pack was refunded, rewards paid',
    'the stake returned to the purchase that paid the debt',
    'a dispute won after the stake was returned',
    'a club shop item bought',
    'merchandise bought',
    'club Diamond Costs paid',
    'club Diamond Costs refunded in two parts',
    'union Diamond Costs refunded',
    'a dispute won after Diamond Costs were refunded',
    'a hand lost takes purchased Diamonds first',
    'Diamonds won at a table are rewards',
    'a top-up holds purchased Diamonds first',
    'a top-up comes home with the winnings',
    'the loser of that hand',
    'a tournament entry and its add-on hold purchased Diamonds first',
    'a tournament entry and its add-on refunded',
    'a tournament entry partly paid to the prizes',
    'a mixed spin promised regular chips before install',
  ];
  const find = (from: Map<string, string>, name: string) =>
    from.get(name) ?? [...from].find(([key]) => key.startsWith(name))?.[1] ?? `MISSING ${name}`;

  it.each(CHANGED)('%s', (name) => {
    expect(find(before, name), 'the old functions').toMatch(/^FAIL /);
    expect(find(after, name), 'the new functions').toMatch(/^PASS /);
  });
  it.each(KEPT)('%s, as before', (name) => {
    expect(find(before, name), 'the old functions').toMatch(/^PASS /);
    expect(find(after, name), 'the new functions').toMatch(/^PASS /);
  });
  it('plays no case that this file does not name', () => {
    const named = [...CHANGED, ...KEPT];
    expect([...after.keys()].filter((key) => !named.some((name) => key.startsWith(name)))).toEqual(
      []
    );
  });
});

describe('a card purchase that pays an older debt', () => {
  it('counts only what reached the wallet, so the next reward Diamonds are rewards', () => {
    expect(settledBefore).toEqual([
      'true',
      '300 in the wallet, 800 in packs',
      '400 in the wallet, 800 in packs',
    ]);
    expect(settle()).toEqual([
      'true',
      '300 in the wallet, 300 in packs',
      '400 in the wallet, 300 in packs',
    ]);
  });
});

describe('the record of a prize is exactly what it owes', () => {
  const leak = (change: string) =>
    Number(
      s
        .play(
          `begin; select lab.fund(1e6, 0, 0); select lab.hold(lab.u(5), 1000, 500) is null;
           select lab.spin(lab.u(5), 1500, 2) ->> 'ok'; set constraints all immediate;
           set local session_replication_role = replica; ${change}
           select lab.act(null); select fn_ca_promo_untracked_leak_check() ->> 'leak_count'; rollback;`
        )
        .split('\n')
        .at(-1)
    );
  it('a short promo record is a leak, and so is promo on a purchased share', () => {
    const grant = 'update ca_promo_play_through_grants set amount =';
    const who = 'where user_id = lab.u(5);';
    expect(leak('')).toBe(0);
    expect(leak(`${grant} 4.99, remaining = 4.99 ${who}`)).toBe(1);
    expect(leak(`${grant} 15, remaining = 15 ${who}`)).toBe(1);
    expect(leak(`delete from ca_promo_play_through_grants ${who}`)).toBe(1);
  });
});

/** The preview as production has it, with the day the figure for older pages ends. */
const previewBody = () => {
  const body = s.play(
    `select pg_get_functiondef('fn_ca_my_diamond_spin_funding_preview(bigint)'::regprocedure);`
  );
  const found = body.match(/now\(\) < '([^']+)'::timestamptz/g) ?? [];
  expect(found).toHaveLength(1);
  return { body, ends: found[0].match(/'([^']+)'/)![1] };
};
/** What a player with these Diamonds is told. The end is moved, so no hour of the clock decides. */
const preview = (purchased: number, reward: number, ends: 'infinity' | '-infinity') => {
  const now = previewBody();
  return JSON.parse(
    s
      .play(
        `begin; ${now.body.replace(now.ends, ends)};
         select lab.hold(lab.u(5), ${purchased}, ${reward}) is null; select lab.act(lab.u(5));
         select fn_ca_my_diamond_spin_funding_preview(${purchased + reward}); rollback;`
      )
      .split('\n')
      .at(-1)!
  );
};

describe('an open tab never promises more than the server pays', () => {
  it('the one word an older page reads is true only when every chip is regular', () => {
    for (const ends of ['infinity', '-infinity'] as const) {
      expect(preview(1000, 500, ends).payout_unrestricted).toBe(false);
      expect(preview(999, 1, ends).payout_unrestricted).toBe(false);
      expect(preview(1000, 0, ends).payout_unrestricted).toBe(true);
    }
  });
  it('the largest regular entry an older page names is one purchased Diamonds cover', () => {
    for (const purchased of [1, 2, 3, 80, 999, 1000]) {
      const told = preview(purchased, 500, 'infinity');
      const entry = Math.floor((told.purchased_diamonds * 2 - 1) / 2) * 2;
      expect(entry).toBeLessThanOrEqual(purchased);
      expect(told.purchased_available).toBe(purchased);
    }
  });
});

// A test that turns red on a date fails for everybody on that day, so the date is in the function
// and the function ends the figure itself. This holds it to 14 days.
describe('the figure for pages that were open at the change ends by itself', () => {
  it('at most 14 days after the migration, and the body says what removes it', () => {
    const { body, ends } = previewBody();
    expect(
      s.play(
        `select '${ends}'::timestamptz <= '2027-01-01 03:45:00+00'::timestamptz + interval '14 days';`
      )
    ).toBe('t');
    expect(body).toContain('follow-up "remove the old page figure');
  });
  it('after that date every page is given the true figure', () => {
    expect(preview(1000, 500, '-infinity').purchased_diamonds).toBe(1000);
  });
});

describe('the shortest plays that once disagreed', () => {
  const sequence = (call: string) =>
    s.play(`begin; select setseed(0.5) is null; select lab.${call}; rollback;`).split('\n').at(-1);
  it('a pack in dispute pays for a spin that wins Diamonds, and the dispute is won', () => {
    expect(sequence('seq_dispute()')).toBe('0 purchased, 0 in dispute, rewards true');
  });
  it('after such a spin, a card refund takes the rewards and then the newest pack', () => {
    expect(sequence('seq_refund()')).toBe('250 purchased, 0 in dispute, rewards false');
  });
  it('a prize of Diamonds the owner is short of is covered by the house, then issued', () => {
    expect(sequence('seq_cover(0)')).toBe('owner 100, house 0, rest issued t, house left 0');
    expect(sequence('seq_cover(7)')).toBe('owner 100, house 7, rest issued t, house left 0');
  });
});

describe('random play', () => {
  it('holds after every step, with every kind of movement mixed in', () => {
    const target = Number(process.env.SPLIT_SPINS ?? 200);
    const spins = () =>
      Number(s.play(`select coalesce((select n from lab.tally where k = 'spin'), 0);`));
    for (let batch = 0; spins() < target; batch += 1) {
      const steps = Array.from({ length: 200 }, (_, i) => `select lab.safe(${batch * 200 + i});`);
      try {
        s.play(
          `set client_min_messages = error; select setseed(${(SEED * 97 + batch) / 1e6});\n${steps.join('\n')}`
        );
      } catch (error) {
        throw new Error(`random play, SPLIT_SEED=${SEED}: ${(error as Error).message}`);
      }
    }
    expect(spins()).toBeGreaterThanOrEqual(target);
    // Which prizes come up there is luck. The two kinds checked below are played on purpose: a mixed
    // Plinko game of four drops with one store holding chips, so that store pays every drop.
    for (const [i, payer] of ['bank', 'union', 'platform'].entries())
      expect(
        s.play(`set client_min_messages = error; select lab.paidby(lab.u(${5 + i}), '${payer}');`)
      ).toBe(`${payer} 4`);
    expect(
      s
        .play(`select lab.act(null); select fn_ca_promo_untracked_leak_check() ->> 'leak_count';`)
        .split('\n')
        .at(-1)
    ).toBe('0');
    const told = `from wheel_bonus_awards a where fn_diamond_award_split(a.id) is not null`;
    const banked = `from ca_promo_play_through_grants g join chip_ledger l on g.source_ref = 'chip_ledger:' || l.id
      where l.idempotency_key ~ '^plinko-drop:.*:(bank|union|platform)$'`;
    // What the page is told about each game is the split that was paid.
    expect(Number(s.play(`select count(*) ${told};`))).toBeGreaterThan(0);
    expect(
      s.play(
        `select count(*) ${told} and fn_wheel_bonus_public_award(a, true) -> 'prize_split' is distinct from fn_diamond_award_split(a.id);`
      )
    ).toBe('0');
    // A Plinko drop paid by a bank is one of the grants of its game.
    expect(Number(s.play(`select count(*) ${banked};`))).toBeGreaterThan(0);
    expect(
      s.play(
        `select count(*) ${banked} and g.id not in (select x.id from fn_ca_promo_plinko_grants(split_part(l.idempotency_key, ':', 2)::uuid) x);`
      )
    ).toBe('0');
  }, 3_600_000);
});
