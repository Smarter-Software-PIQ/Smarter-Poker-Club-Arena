/**
 * LAW: A DIAMOND THE MINT RETIRES LEAVES THE PACK IT WAS BOUGHT IN (Ruling 27, 2027-01-01).
 *
 * diamond_purchase_lots is the only proof that a Diamond was paid for. fn_ca_burn took Diamonds out
 * of a wallet and left the lots alone. Free Diamonds the Mint then gave, which no other step checks
 * against the lots, read as bought and could win chips that cash out.
 *
 * Production's own functions are played with the burn production had, then with the migration, then
 * with the newest burn in the repository, so a later rewrite that drops the line fails here.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newestFunction } from './helpers/promoRulesToday';
import { PromoStory } from './helpers/promoStory';

const fixture = (name: string) =>
  readFileSync(join(__dirname, 'fixtures', 'diamond-prize-splits', name), 'utf8');

/** 300 bought and 100 free Diamonds, `taken` retired, then the Mint gives 250 free ones. */
const story = (taken: number) => `
  begin;
  select lab.reward(lab.u(5), 100) is null; select lab.buy(lab.u(5), 300) is null;
  select lab.act(null);
  select 'ok=' || (fn_ca_burn('diamonds', 'player', lab.u(5), ${taken}, 'A real reason to retire', 'law-burn')->>'ok');
  select format('burned: %s bought of %s', lab.lots(lab.u(5)), lab.dia(lab.u(5)));
  select fn_ca_burn('diamonds', 'player', lab.u(5), ${taken}, 'A real reason to retire', 'law-burn')->>'replayed' = 'true';
  select format('replayed: %s bought of %s', lab.lots(lab.u(5)), lab.dia(lab.u(5)));
  select 'ok=' || (fn_ca_mint('diamonds', 'player', lab.u(5), 250, 'A real reason to give them', 'law-mint', 'promotional')->>'ok');
  select format('rewarded: %s bought of %s', lab.lots(lab.u(5)), lab.dia(lab.u(5)));
  rollback;`;

let s: PromoStory;
const told = (taken: number) =>
  s
    .play(story(taken))
    .split('\n')
    .filter((line) => /^(ok|burned|replayed|rewarded)[=:]/.test(line));
let before: string[];
let migrated: string[];

beforeAll(() => {
  s = PromoStory.empty();
  for (const file of ['production-2026-12-31.sql', 'world.sql', 'play.sql']) s.play(fixture(file));
  s.play(newestFunction('public.fn_ca_release_claim'));
  s.play(newestFunction('public.fn_ca_burn', '20270101073551'));
  s.migrate('_chips_follow_the_diamonds_that_paid_for_them.sql');
  before = told(350);
  // Somebody holds a pack, so the migration's own proof burns one of theirs and undoes it.
  s.play('begin; select lab.buy(lab.u(6), 300); commit;');
  s.migrate('_a_burned_diamond_leaves_its_pack.sql');
  migrated = told(350);
  s.play(newestFunction('public.fn_ca_burn'));
}, 600_000);
afterAll(() => s?.stop());

describe('a retired Diamond leaves its pack', () => {
  const RIGHT = [
    'ok=true',
    'burned: 50 bought of 50',
    'replayed: 50 bought of 50',
    'ok=true',
    'rewarded: 50 bought of 300',
  ];

  it('the burn production had left the whole pack counting, and free Diamonds then read as bought', () => {
    expect(before).toEqual([
      'ok=true',
      'burned: 300 bought of 50',
      'replayed: 300 bought of 50',
      'ok=true',
      'rewarded: 300 bought of 300',
    ]);
  });

  it('the migration takes them out of the pack once', () => {
    expect(migrated).toEqual(RIGHT);
  });

  it('the proof the migration runs moves nothing', () => {
    const left = s.play(`select format('%s of %s, %s claims', lab.lots(lab.u(6)), lab.dia(lab.u(6)),
      (select count(*) from ca_op_claims where op_id like 'probe-%'))`);
    expect(left).toBe('300 of 300, 0 claims');
  });

  it('the newest burn still does', () => {
    expect(told(350)).toEqual(RIGHT);
  });

  it('free Diamonds still leave first', () => {
    expect(told(60)).toEqual([
      'ok=true',
      'burned: 300 bought of 340',
      'replayed: 300 bought of 340',
      'ok=true',
      'rewarded: 300 bought of 590',
    ]);
  });
});
