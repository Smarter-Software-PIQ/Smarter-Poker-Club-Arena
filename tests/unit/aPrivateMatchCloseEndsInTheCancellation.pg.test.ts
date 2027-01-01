import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { installNewest } from '../helpers/newestFunctionText';
import { PromoStory } from '../helpers/promoStory';

/**
 * THE CREATOR OF A PRIVATE MATCH CAN CLOSE IT (2026-12-31, alerts 466334, 466353, 466359).
 *
 * The close set the event to CANCELLED itself. Production refuses that from anything but the
 * receipted cancellation, so one creator pressed the button 14 times and was refused 14 times.
 * scripts/ci/cancel-chain proves the whole chain on production's schema, but only when a file of
 * its own changes. This plays the close as the newest migration leaves it, beside the one rule that
 * refused it, in a required check. The cancellation is a stand-in that holds to the real one's
 * terms: it answers only the engine, and refunds every entry.
 */
const NAME = 'fn_close_private_seat_first_match';
const FIX = '20261231042409';
const HOST = 'a0000000-0000-0000-0000-000000000001';
const FRIEND = 'a0000000-0000-0000-0000-000000000002';
const MATCH = 'c0000000-0000-0000-0000-000000000001';

const WORLD = `
create schema auth; create schema smarter_private;
create function auth.uid() returns uuid language sql stable as
  $$ select (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid $$;
create table tournaments(id uuid primary key, status text, started_at timestamptz, current_players int);
create table tables(id uuid, tournament_id uuid, status text);
create table tournament_players(id bigserial, tournament_id uuid, user_id uuid, status text);
create table private_seat_first_matches(tournament_id uuid primary key, creator_user_id uuid, status text,
  closed_at timestamptz, updated_at timestamptz);
create table private_game_holds(tournament_id uuid, status text, cancelled_at timestamptz, updated_at timestamptz);
create table heads_up_wait_holds(tournament_id uuid, wait_mode text, invite_token text, hold_expires_at timestamptz, updated_at timestamptz);
create table spin_reserve_ledger(tournament_id uuid, kind text);
create table refunds(user_id uuid, actor uuid);
create table on_freeze(on_break boolean);
create function fn_platform_frozen() returns boolean language sql as 'select on_break from on_freeze';
create function fn_caller_session_is_live() returns boolean language sql as 'select true';
create function smarter_private.cancellation_lane(uuid) returns void language sql as 'select';
create function fn_tournament_primary_table(uuid) returns uuid language sql as 'select id from tables where tournament_id = $1';
create function fn_ca_unregister_tournament_player_exact(uuid, uuid, uuid, text) returns jsonb language plpgsql as $$ begin
  update tournament_players set status = 'refunded' where tournament_id = $1 and user_id = $2;
  insert into refunds values ($2, $2); return '{"ok": true}'; end $$;
-- What refused the creator: an event is cancelled by the cancellation, or not at all.
create function lifecycle() returns trigger language plpgsql as $$ begin
  if new.status = 'CANCELLED' and old.status <> 'CANCELLED' and coalesce(current_setting('app.cancelling', true), '') <> 'yes' then
    raise exception 'Tournament lifecycle changes must use fn_close_managed_game' using errcode = '42501';
  end if; return new; end $$;
create trigger lifecycle before update on tournaments for each row execute function lifecycle();
create function atomic_cancel_tournament(p_id uuid, p_actor uuid) returns jsonb language plpgsql as $$
declare n int; begin
  if nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role' is distinct from 'service_role' then
    raise exception 'only the engine cancels an event with players' using errcode = '42501';
  end if;
  update tournament_players set status = 'refunded' where tournament_id = p_id and status = 'registered';
  get diagnostics n = row_count;
  insert into refunds select user_id, p_actor from tournament_players where tournament_id = p_id;
  perform set_config('app.cancelling', 'yes', true);
  update tournaments set status = 'CANCELLED', current_players = 0 where id = p_id;
  perform set_config('app.cancelling', '', true);
  return jsonb_build_object('ok', true, 'fully_settled', true, 'status', 'CANCELLED', 'tournament_id', p_id,
    'actor_id', p_actor, 'source_player_count', n);
end $$;
`;

describe('the creator of a private match can close it', () => {
  let s: PromoStory;
  const claims = (who: string) => `{"sub":"${who}","role":"authenticated"}`;
  const close = (who = HOST) =>
    `select set_config('request.jwt.claims', '${claims(who)}', false) \\g /dev/null
     select ${NAME}('${MATCH}');`;
  const state = () =>
    s.play(`select concat_ws(' ', (select status from tournaments), (select status from private_seat_first_matches),
      (select count(*) from refunds), (select string_agg(distinct status, ',') from tournament_players));`);

  beforeAll(() => {
    s = PromoStory.empty();
    s.play(WORLD);
  }, 60_000);
  afterAll(() => s?.stop());
  beforeEach(() => {
    s.play(`truncate tournaments, tables, tournament_players, private_seat_first_matches, private_game_holds,
        heads_up_wait_holds, spin_reserve_ledger, refunds, on_freeze;
      insert into on_freeze values (false);
      insert into tournaments values ('${MATCH}', 'REGISTERING', null, 2);
      insert into tables values (gen_random_uuid(), '${MATCH}', 'waiting');
      insert into tournament_players(tournament_id, user_id, status) values ('${MATCH}', '${HOST}', 'registered'), ('${MATCH}', '${FRIEND}', 'registered');
      insert into private_seat_first_matches values ('${MATCH}', '${HOST}', 'open');
      ${installNewest(NAME)}`);
  });

  it('is a real test: the close as it was is refused, and nobody is refunded', () => {
    s.play(installNewest(NAME, FIX));
    expect(s.refusal(close())).toContain('must use fn_close_managed_game');
    expect(state()).toBe('REGISTERING open 0 registered');
  });

  it('closes the match, refunds everyone once, and gives the creator back their own sign-in', () => {
    const [answer, after] = s
      .play(`${close()} select current_setting('request.jwt.claims');`)
      .split('\n');
    expect(JSON.parse(answer)).toMatchObject({ ok: true, closed: true, refunded_count: 2 });
    expect(after).toBe(claims(HOST));
    expect(state()).toBe('CANCELLED closed 2 refunded');
    expect(s.play(`select distinct actor from refunds;`)).toBe(HOST);
    expect(JSON.parse(s.play(close()))).toMatchObject({ ok: true, already_closed: true });
    expect(state()).toBe('CANCELLED closed 2 refunded');
  });

  it.each([
    ['a friend', FRIEND, '', 'not_creator'],
    ['a maintenance break', HOST, 'update on_freeze set on_break = true;', 'platform_frozen'],
    [
      'a game being dealt',
      HOST,
      'update tournaments set started_at = now();',
      'game_already_started',
    ],
    [
      'a Spin whose prize is drawn',
      HOST,
      `insert into spin_reserve_ledger values ('${MATCH}', 'jackpot_draw');`,
      'game_already_started',
    ],
  ])('refuses %s and moves nothing', (_what, who, first, reason) => {
    s.play(first || 'select 1;');
    expect(JSON.parse(s.play(close(who)))).toMatchObject({ ok: false, reason });
    expect(state()).toBe('REGISTERING open 0 registered');
  });
});
