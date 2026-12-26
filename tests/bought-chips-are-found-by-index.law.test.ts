/**
 * LAW: "HOW MANY CHIPS DID HE BUY" NEVER READS A PLAYER'S WHOLE LEDGER (2026-12-26).
 *
 * WHY THIS BROKE: the question was written when nobody had a long history, and no index
 * held only purchases and claims. A Horse has thousands of ledger rows, so asking it took
 * up to 6.3 s, and from December 25 it was asked inside the charge that paid off a promo.
 * A test on a small wallet is fast either way, so this one counts the rows that are read.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  PROMO_EVENTS,
  PROMO_NEIGHBOURS,
  PROMO_RULES,
  PROMO_WORLD,
} from './helpers/promoRulesInForce';
import { PromoStory } from './helpers/promoStory';

const ROWS = 6000;
let story: PromoStory;

/** Ledger rows fetched from the table while production's own function answers. */
function ask() {
  const fetched = () =>
    Number(
      story.play(
        `select idx_tup_fetch + seq_tup_read from pg_stat_user_tables where relid = 'public.chip_ledger'::regclass`
      )
    );
  const before = fetched();
  const bought = Number(story.play(`select fn_ca_net_deposits(cl(), lu('busy'))`));
  return { bought, read: fetched() - before };
}

beforeAll(() => {
  story = PromoStory.start(PROMO_RULES, PROMO_NEIGHBOURS);
  story.play(PROMO_EVENTS + PROMO_WORLD);
  for (const step of [
    '_promo_only_cashouts_are_approved_from_the_15th.sql',
    '_players_and_owners_hear_before_a_promo_deadline.sql',
    '_one_person_has_one_promo_limit.sql',
    '_a_deposit_cashed_out_unplayed_is_no_deposit.sql',
  ])
    story.migrate(step);
  story.play(`select l_new('busy'); select l_dep('busy', 40);
    -- The two indexes production already had, and years of prizes and buy-ins.
    create index if not exists idx_chip_ledger_club_to_created on chip_ledger (club_id, to_entity_id, created_at);
    create index if not exists idx_chip_ledger_club_from_created on chip_ledger (club_id, from_entity_id, created_at);
    set session_replication_role = replica;
    insert into chip_ledger (club_id, from_type, from_entity_id, to_type, to_entity_id, amount, category, created_at)
      select cl(), 'prize_liability', gen_random_uuid(), 'player_wallet', lu('busy'), 1, 'tournament_prize', now() - i * interval '1 minute'
        from generate_series(1, ${ROWS}) i;
    insert into chip_ledger (club_id, from_type, from_entity_id, to_type, to_entity_id, amount, category, created_at)
      select cl(), 'player_wallet', lu('busy'), 'table_stack', gen_random_uuid(), 1, 'buyin', now() - interval '1 day' - i * interval '1 minute'
        from generate_series(1, ${ROWS}) i;
    insert into chip_ledger (club_id, from_type, from_entity_id, to_type, to_entity_id, amount, category, created_at)
      select cl(), 'player_wallet', gen_random_uuid(), 'table_stack', gen_random_uuid(), 1, 'buyin', now()
        from generate_series(1, ${ROWS * 5});`);
  story.play('vacuum analyze chip_ledger;');
}, 240_000);
afterAll(() => story?.stop());

it('reads a handful of rows, not his history, and gives the same answer', () => {
  const was = ask();
  expect(was.bought).toBe(40);
  // The fault, replayed: every prize and every buy-in is read and thrown away.
  expect(was.read).toBeGreaterThan(ROWS);

  story.migrate('_bought_chips_are_found_by_index_not_by_reading_the_whole_led.sql');
  story.play('vacuum analyze chip_ledger;');
  const is = ask();
  expect(is.bought).toBe(40);
  expect(is.read).toBeLessThan(50);
});

it('a hand, a buy-in and a prize write to neither index', () => {
  // 42,000 ledger rows of play, and each index still fits in its first two pages.
  for (const name of ['idx_chip_ledger_bought_by_player', 'idx_chip_ledger_claimed_from_player'])
    expect(
      Number(story.play(`select pg_relation_size('public.${name}'::regclass) / 8192`))
    ).toBeLessThanOrEqual(2);
});
