/**
 * LAW: TOURNAMENT CHIPS ARE NOT MONEY A CLUB HOLDS (2027-01-02).
 *
 * A tournament stack counts the game, not money, and the list of what a club still holds before it
 * joins a union added it up as chips. Only a cash seat counts. An event somebody is in stops the join
 * under its own name, and one nobody has entered does not. Production's own functions, on bare tables.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newestFunction } from './helpers/promoRulesToday';
import type { PromoStory } from './helpers/promoStory';
import {
  ask,
  given,
  OWN,
  PLAYER,
  REFUSED,
  route,
  STRANGER,
  table,
  unionFence,
} from './helpers/unionFence';

/** The list as it was until this change, from the file that installed it. */
const before = () => {
  const file = readFileSync(
    resolve(
      __dirname,
      '../supabase/migrations/20270101212713_a_borrowed_horse_is_not_a_player_who_joined.sql'
    ),
    'utf8'
  );
  const from = file.indexOf('CREATE OR REPLACE FUNCTION public.fn_club_union_join_blockers');
  return file.slice(from, file.indexOf('$function$;', file.indexOf('$function$', from) + 12) + 11);
};

let then: PromoStory;
let s: PromoStory;
beforeAll(() => {
  then = unionFence('today');
  then.play(before());
  s = unionFence('today');
}, 180_000);
afterAll(() => {
  then?.stop();
  s?.stop();
});

const EVENT = `'e0000000-0000-4000-8000-000000000001'::uuid`;
const FELT = `'e0000000-0000-4000-8000-000000000002'::uuid`;
/** One event of the club: its state, who is in it, and the stack one of them sits behind. */
const event = (status: string, entrant = true, stack = 0) =>
  given(`insert into tournaments(id, club_id, status) values (${EVENT}, ${OWN}, '${status}');
    insert into tables(id, club_id, tournament_id) values (${FELT}, ${OWN}, ${EVENT});
    ${entrant ? `insert into tournament_players(tournament_id, user_id, club_id) values (${EVENT}, ${PLAYER}, ${OWN});` : ''}
    ${stack ? `insert into table_seats(table_id, user_id, club_id, stack) values (${FELT}, ${PLAYER}, ${OWN}, ${stack});` : ''}`);
const cash = (stack: number) =>
  given(
    `insert into table_seats(table_id, user_id, club_id, stack) values (${table.own}, ${STRANGER}, ${OWN}, ${stack});`
  );
const list = (on: PromoStory, world: string) =>
  JSON.parse(ask(on, world, `fn_club_union_join_blockers(${OWN})`)!) as Record<string, unknown> & {
    steps: string[];
  };
const WAIT = '1 Tournament Has Players In. Let It Finish, Or Cancel It.';

describe('what a club holds before it joins a union', () => {
  it('a running event was ten thousand chips, and is none', () => {
    const world = event('RUNNING', true, 10_000);
    expect(list(then, world)).toMatchObject({ chips_on_felt: 10_000, total: 10_000 });
    expect(list(s, world)).toMatchObject({
      chips_on_felt: 0,
      open_seats: 0,
      total: 0,
      events_unfinished: 1,
      is_empty: false,
      steps: [WAIT],
    });
    expect(route(s, world)).toBe(REFUSED);
  });

  it('a cash seat beside it is still counted, to the cent', () => {
    const world = event('RUNNING', true, 10_000) + cash(40.25);
    expect(list(s, world)).toMatchObject({
      chips_on_felt: 40.25,
      open_seats: 1,
      total: 40.25,
      steps: [
        '40.25 Chips Are On Your Tables. Ask Every Player To Leave, Then Close The Tables.',
        WAIT,
      ],
    });
  });

  it('a seat an ended event left behind never stops the club again', () => {
    const world = event('COMPLETED', true, 10_000);
    expect(route(then, world)).toBe(REFUSED);
    expect(route(s, world)).toBe('joined');
  });

  it.each(['REGISTERING', 'LATE_REG', 'BAGGED', 'COMPLETING'])(
    'a free event with a player in it is named while it is %s, though nobody has a stack',
    (status) => {
      expect(list(then, event(status))).toMatchObject({ is_empty: true, steps: [] });
      expect(list(s, event(status))).toMatchObject({ is_empty: false, steps: [WAIT] });
      expect(route(s, event(status))).toBe(REFUSED);
    }
  );

  it('two are counted together', () => {
    const second = given(
      `insert into tournaments(id, club_id, status) values (gen_random_uuid(), ${OWN}, 'RUNNING');`
    );
    expect(list(s, event('REGISTERING') + second).steps).toEqual([
      '2 Tournaments Have Players In. Let Them Finish, Or Cancel Them.',
    ]);
  });

  it('an event nobody has entered is not in the way, and the join closes it', () => {
    expect(list(s, event('REGISTERING', false))).toMatchObject({ is_empty: true, steps: [] });
    expect(route(s, event('REGISTERING', false))).toBe('joined');
  });

  it('names the states that are not over, so no ended event is read to find them', () => {
    // NOT IN ('COMPLETED', 'CANCELLED') has no index: on a full-size copy the list went from 125,018 to 326,556 pages.
    const body = newestFunction('public.fn_club_union_join_blockers');
    expect(body).toMatch(
      /t\.status IN \('ANNOUNCED', 'REGISTERING', 'LATE_REG', 'RUNNING', 'COMPLETING', 'BAGGED'\)/
    );
    expect(body).not.toMatch(/status\s+NOT\s+IN/i);
  });

  it('what an event owes is still counted as chips', () => {
    const owed = given(
      `insert into tournament_escrow(tournament_id, prize_balance) values (${EVENT}, 45);`
    );
    expect(list(s, event('RUNNING', true, 10_000) + owed)).toMatchObject({
      prizes_owed: 45,
      total: 45,
      steps: [
        WAIT,
        '45.00 Chips Are Prize Money Not Paid Yet. Finish Or Cancel The Events That Owe It.',
      ],
    });
  });

  it("a borrowed Horse's tournament stack is not the club's bank either", () => {
    const lent = (stack: number) =>
      event('RUNNING', true, stack) +
      given(
        `insert into smarter_private.club_horse_visits(club_id, horse_id, status) values (${OWN}, ${PLAYER}, 'open');`
      );
    expect(list(then, lent(10_000))).toMatchObject({ horses_out: 10_000 });
    expect(list(s, lent(10_000))).toMatchObject({ horses_out: 0, horses_out_count: 1, total: 0 });
  });
});
