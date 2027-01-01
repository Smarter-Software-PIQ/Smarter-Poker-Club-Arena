/**
 * LAW: A UNION JOIN AND A NEW GAME TAKE THEIR LOCKS IN ONE ORDER (2027-01-01).
 *
 * Opening a game locks the club's row and then the club's game key. A join took the key first and
 * the row second, so at the same moment each held what the other needed and PostgreSQL refused one:
 * the join, or the game. The two are played here at once, with production's own guard.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { newestFunction } from './helpers/promoRulesToday';
import { PromoStory } from './helpers/promoStory';

const NAME = 'smarter_private.guard_member_club_standalone_game';
/** The guard as it ran before this change. */
const before = () => newestFunction(NAME, '20270101113055');

const [CLUB, UNION] = [1, 2].map((n) => `'a0000000-0000-4000-8000-00000000000${n}'::uuid`);
let s: PromoStory;
beforeAll(() => {
  s = PromoStory.empty();
  s.play(`
    create schema smarter_private;
    create table clubs(id uuid primary key); insert into clubs values (${CLUB}), (${UNION});
    create table union_clubs(union_id uuid, club_id uuid, joined_at timestamptz, unique (union_id, club_id));
    create table cash_games(club_id uuid references clubs, enabled boolean, state text);
    create table tables(club_id uuid, is_private boolean, is_deleted boolean, status text);
    create table tournament_schedules(club_id uuid, active boolean);
    create function fn_ca_lock_settlement_lane_for_club(p_club uuid) returns void language sql as
      $$select pg_advisory_xact_lock(hashtextextended('ca:club-settlement-lane:v1:' || p_club::text, 0))$$;
    ${before()}
    create trigger member_club_standalone_game_guard before insert or update of club_id, union_id, joined_at on union_clubs
      for each row execute function ${NAME}();
    -- The club's row is taken again by the check that the club is empty, which runs after the guard.
    create function row_lock() returns trigger language plpgsql as
      $$begin perform 1 from clubs where id = new.club_id for update; return new; end$$;
    create trigger trg_club_enters_a_union_empty before insert on union_clubs for each row execute function row_lock();
    create trigger member_club_standalone_game_guard after insert or update on cash_games
      for each row execute function ${NAME}();`);
}, 120_000);
afterAll(() => s?.stop());

/** A game holds the club's row, as its first step does, when the join starts. Then it asks for its key. */
const both = () =>
  s.crossing(
    `select 1 from clubs where id = ${CLUB} for key share;`,
    `insert into union_clubs(union_id, club_id) values (${UNION}, ${CLUB})`,
    `insert into cash_games values (${CLUB}, true, 'active');`
  );
const clean = () => s.play('delete from union_clubs; delete from cash_games;');

it('they refused each other, and now the join waits for the game', () => {
  expect(both().first).toMatch(/deadlock detected/);
  clean();
  s.play(newestFunction(NAME));
  expect(both()).toEqual({ first: 'done', second: 'done' });
  clean();
}, 60_000);

it('a membership written again takes no lane, so the union it is in never waits for it', () => {
  s.play(newestFunction(NAME));
  s.play(`insert into union_clubs(union_id, club_id) values (${UNION}, ${CLUB});`);
  const lanes = `select count(*) from pg_locks where locktype = 'advisory' and mode = 'ExclusiveLock'`;
  const write = (pair: string) =>
    s.play(`begin; insert into union_clubs(union_id, club_id) values (${pair})
      on conflict (union_id, club_id) do update set club_id = excluded.club_id; ${lanes}; rollback;`);
  expect(write(`${UNION}, ${CLUB}`)).toBe('1');
  expect(write(`${CLUB}, ${UNION}`)).toBe('2');
  clean();
});
