/**
 * LAW: THE HORSE PRESENCE TICK NEVER HOLDS UP A HAND SAVE (2026-12-31).
 *
 * The tick locked profiles rows FOR UPDATE. Saving a tournament hand checks profiles by
 * foreign key for every seat, and that lock is the one that makes the check wait. The
 * tick shares a transaction with every other minute watch, so hands waited up to 38
 * seconds and were cancelled at 8. Played with two sessions on a scratch PostgreSQL.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { newestFunction } from './helpers/promoRulesToday';
import { PromoStory } from './helpers/promoStory';

const TICK = 'smarter_private.fn_horse_presence_tick';
const SAVE = 'set statement_timeout = 1500; select save_hand();';
let s: PromoStory;

beforeAll(() => {
  s = PromoStory.empty();
  // The horse has posted just now, so the tick always wants it online.
  s.play(`
    create schema smarter_private;
    create table profiles(id uuid primary key, is_online boolean, last_seen timestamptz);
    create table content_authors(profile_id uuid, timezone text, is_active boolean);
    create table social_posts(author_id uuid, created_at timestamptz);
    create table social_comments(author_id uuid, created_at timestamptz);
    create table social_likes(user_id uuid, created_at timestamptz);
    create table tournament_players(user_id uuid references profiles(id), chips integer);
    insert into profiles values('00000000-0000-0000-0000-000000000001', false, null);
    insert into content_authors values('00000000-0000-0000-0000-000000000001', 'UTC', true);
    insert into social_posts values('00000000-0000-0000-0000-000000000001', now());
    create function save_hand() returns text language sql as $$
      insert into tournament_players select id, 100 from profiles returning 'saved' $$;`);
}, 60_000);
afterAll(() => s?.stop());

it('is a real test: the lock it used to take makes the hand save wait and be cancelled', () => {
  s.play(newestFunction(TICK).replaceAll('FOR NO KEY UPDATE OF pr', 'FOR UPDATE OF pr'));
  expect(s.during(`select ${TICK}();`, SAVE)).toContain(
    'canceling statement due to statement timeout'
  );
});

it('a hand is saved while the tick has written its rows and not committed', () => {
  s.play(newestFunction(TICK));
  expect(s.during(`select ${TICK}();`, SAVE).split('\n')).toEqual(['1', 'saved']);
});

it('a row another writer holds is still skipped, never waited for', () => {
  s.play(newestFunction(TICK));
  expect(
    s.during(
      'update profiles set is_online = false;',
      `set statement_timeout = 1500; select ${TICK}();`
    )
  ).toBe('0');
});
