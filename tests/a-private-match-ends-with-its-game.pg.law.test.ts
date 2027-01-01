/**
 * LAW: A PRIVATE MATCH ENDS WITH ITS GAME (2026-12-31).
 *
 * Two refunded private Spins and two finished Heads-Ups stayed 'open' in production with their
 * friends' seats still 'holding': only the creator's own close wrote an ending. Here production's
 * conclusion trigger, both refund sweeps and every function that reads these rows run together on
 * PostgreSQL, before and after the migration. Every ending settles the rows, and no reader answers
 * a player differently because of it.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { carryForward } from './helpers/carryForward';
import { PromoStory } from './helpers/promoStory';

const DIR = join(__dirname, '../supabase/migrations');
const read = (suffix: string) => {
  const files = readdirSync(DIR).filter((f) => f.endsWith(suffix));
  if (files.length !== 1) throw new Error(`${suffix}: ${files.length} files`);
  return readFileSync(join(DIR, files[0]), 'utf8');
};
/** One whole function out of the migration that last wrote it. */
const body = (suffix: string, name: string) => {
  const sql = read(suffix);
  const at = sql.search(new RegExp(`CREATE (OR REPLACE )?FUNCTION public\\.${name}\\(`));
  const tag = /AS (\$\w*\$)/.exec(sql.slice(at))?.[1];
  if (at < 0 || !tag) throw new Error(`${name} is not in ${suffix}`);
  const open = sql.indexOf(tag, at) + tag.length;
  return `${sql.slice(at, sql.indexOf(tag, open) + tag.length)};`;
};
const HOLDS = '_a_private_game_holds_its_seats_for_invited_friends.sql';
const MATCHES = '_player_created_private_heads_up_and_spin_matches.sql';
const table = (suffix: string, name: string) => {
  const sql = read(suffix);
  const at = sql.indexOf(`CREATE TABLE IF NOT EXISTS public.${name} (`);
  return sql.slice(at, sql.indexOf('\n);', at) + 3);
};
const MIGRATION = '_a_private_match_ends_with_its_game.sql';
/** What production ran on December 31, 2026: md5 of pg_get_functiondef. */
const PRODUCTION = {
  fn_tournament_record_conclusion: 'ff1dc28602058962abea8d8dbd3cdb9b',
  fn_spin_expire_unfilled: '6f7ec84ad4c5b1f2734ceb2e6b457743',
  fn_daily_window_close_seat_first_lobbies: '24b15f0c7270567cd11e71db09179325',
  fn_close_private_seat_first_match: 'c405d18d93336e8e7d029c96695f27ec',
  fn_private_match_refund_promise: '0dc28214b8c2dfc1318be666d354286d',
  fn_spin_fill_waits: 'd6e1f248960cdc9330c6da24086d9138',
  fn_private_game_hold_view: 'c663e22bbae20ab5da0e71a7400b1397',
  fn_private_game_entry_refusal: '5fb6757153e511081157cb46f1ecacd6',
  fn_private_game_hold_state: 'fb46f1b4ab346d58b8f83028ba73a70d',
  fn_private_game_live_holds: '543da4c1866fe8d7d5113343f53b89a4',
  fn_accept_private_game_invite: '996b45aea379507599995dffdfc9c2cf',
  fn_cancel_private_game_hold: 'c3dc287bae02b39bbf56b5168ab2adb7',
  fn_private_seat_first_lobby_state: 'fb4948173911f83c792e21e6322533ad',
};

const HOST = 'a0000000-0000-4000-8000-000000000001';
const FRIEND = 'a0000000-0000-4000-8000-000000000002';
const STRANGER = 'a0000000-0000-4000-8000-000000000003';
const CLUB = 'c1000000-0000-4000-8000-000000000001';

const WORLD = `
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA auth; CREATE SCHEMA smarter_private;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.uid', true), '')::uuid $$;
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT 'service_role' $$;
CREATE TABLE tournaments (id uuid PRIMARY KEY, name text, club_id uuid, union_id uuid, status text, variant text, tournament_type text,
  max_players int, started_at timestamptz, start_time timestamptz DEFAULT now(), ended_at timestamptz, created_at timestamptz DEFAULT now(),
  spin_multiplier numeric DEFAULT 0, buy_in_amount numeric DEFAULT 5, satellite_target uuid, satellite_target_id uuid);
CREATE TABLE tables (id uuid PRIMARY KEY, tournament_id uuid, status text DEFAULT 'waiting');
CREATE TABLE table_seats (table_id uuid, user_id uuid, horse_id uuid, joined_at timestamptz, left_at timestamptz);
CREATE TABLE tournament_players (tournament_id uuid, user_id uuid, status text);
CREATE TABLE profiles (id uuid PRIMARY KEY, username text, display_name text, is_horse boolean DEFAULT false);
CREATE TABLE union_clubs (union_id uuid, club_id uuid);
CREATE TABLE wallets (user_id uuid PRIMARY KEY, chips numeric);
CREATE TABLE heads_up_wait_holds (tournament_id uuid PRIMARY KEY, wait_mode text, invite_token text, hold_expires_at timestamptz, updated_at timestamptz);
CREATE TABLE accepted_event_operations (event_kind text, event_id uuid, concluded_at timestamptz, conclusion text);
CREATE TABLE spin_reserve_ledger (tournament_id uuid, kind text);
CREATE TABLE spin_draw_receipts (tournament_id uuid);
CREATE TABLE spin_fill_policy (id boolean PRIMARY KEY DEFAULT true, unfilled_timeout_minutes int);
CREATE TABLE smarter_private.daily_window_policy (singleton boolean PRIMARY KEY DEFAULT true, time_zone text, spin_sng_stop time,
  last_hand time, window_start time, window_end time);
CREATE TABLE operational_alert_events (source text, alertname text, event_key text, status text, last_received_at timestamptz, payload jsonb);
INSERT INTO spin_fill_policy VALUES (true, 160);
INSERT INTO smarter_private.daily_window_policy VALUES (true, 'America/Chicago', '03:00', '04:00', '04:00', '06:00');
INSERT INTO profiles(id, username) VALUES ('${HOST}', 'host'), ('${FRIEND}', 'friend'), ('${STRANGER}', 'stranger');
CREATE FUNCTION fn_platform_frozen() RETURNS boolean LANGUAGE sql AS 'SELECT false';
CREATE FUNCTION fn_caller_session_is_live() RETURNS boolean LANGUAGE sql AS 'SELECT true';
CREATE FUNCTION fn_ca_operator_floor_park_holds(uuid, uuid) RETURNS boolean LANGUAGE sql AS 'SELECT false';
CREATE FUNCTION smarter_private.cancellation_lane(uuid) RETURNS void LANGUAGE sql AS '';
CREATE FUNCTION fn_ca_lock_settlement_lane_for_sweep_member(uuid) RETURNS void LANGUAGE sql AS '';
CREATE FUNCTION fn_sync_seat_first_player_count(uuid) RETURNS void LANGUAGE sql AS '';
CREATE FUNCTION fn_record_operational_alert(text, text, text, text, text, jsonb) RETURNS void LANGUAGE sql AS '';
CREATE FUNCTION fn_private_game_hold_deadline(timestamptz, integer) RETURNS timestamptz LANGUAGE sql STABLE AS 'SELECT $1 + make_interval(secs => $2)';
CREATE FUNCTION fn_tournament_primary_table(uuid) RETURNS uuid LANGUAGE sql STABLE AS 'SELECT id FROM public.tables WHERE tournament_id = $1 LIMIT 1';
CREATE FUNCTION fn_daily_window_seat_first_kind(p_type text, p_max integer) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$ SELECT upper(p_type) IN ('SPIN', 'SNG') $$;
CREATE FUNCTION fn_daily_window_seat_first_lobby_unused(uuid) RETURNS boolean LANGUAGE sql AS $$
  SELECT NOT EXISTS (SELECT 1 FROM public.tournament_players WHERE tournament_id = $1) $$;
-- The cancellation, reduced to its contract: refund every live entry once, release the seats, end the event.
CREATE FUNCTION atomic_cancel_tournament(p_id uuid, p_actor uuid) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE n int; BEGIN
  IF (SELECT status FROM public.tournaments WHERE id = p_id) = 'CANCELLED' THEN RAISE EXCEPTION 'asked twice'; END IF;
  UPDATE public.wallets w SET chips = chips + (SELECT buy_in_amount FROM public.tournaments WHERE id = p_id)
   WHERE w.user_id IN (SELECT user_id FROM public.tournament_players WHERE tournament_id = p_id AND status = 'registered');
  GET DIAGNOSTICS n = ROW_COUNT;
  UPDATE public.tournament_players SET status = 'eliminated' WHERE tournament_id = p_id;
  UPDATE public.table_seats SET left_at = now() WHERE table_id IN (SELECT id FROM public.tables WHERE tournament_id = p_id);
  UPDATE public.tournaments SET status = 'CANCELLED' WHERE id = p_id;
  RETURN jsonb_build_object('ok', true, 'status', 'CANCELLED', 'fully_settled', true, 'tournament_id', p_id, 'actor_id', p_actor,
    'source_player_count', n); END $$;`;

function production(): PromoStory {
  const s = PromoStory.empty();
  s.play(WORLD);
  s.play(
    `${table(HOLDS, 'private_game_holds')}\n${table(HOLDS, 'private_game_admissions')}\n${table(MATCHES, 'private_seat_first_matches')}`
  );
  const functions: [string, string][] = [
    [
      '_one_capability_registry_and_accepted_event_continuation.sql',
      'fn_tournament_record_conclusion',
    ],
    ['_lobby_close_and_spin_expiry_respect_maintenance_freeze.sql', 'fn_spin_expire_unfilled'],
    [
      '_alert_twin_daily_window_and_notif_link_parity.sql',
      'fn_daily_window_close_seat_first_lobbies',
    ],
    [MATCHES, 'fn_close_private_seat_first_match'],
    ['_a_private_match_says_when_it_refunds.sql', 'fn_private_match_refund_promise'],
    ['_a_private_spin_is_not_a_public_board_left_unfilled.sql', 'fn_spin_fill_waits'],
    ...(['hold_view', 'entry_refusal', 'hold_state', 'live_holds'].map((n) => [
      MATCHES,
      `fn_private_game_${n}`,
    ]) as [string, string][]),
    [MATCHES, 'fn_accept_private_game_invite'],
    [MATCHES, 'fn_cancel_private_game_hold'],
    [MATCHES, 'fn_private_seat_first_lobby_state'],
  ];
  s.play(`SET check_function_bodies = off; ${functions.map(([file, name]) => body(file, name)).join('\n')}
    CREATE TRIGGER trg_tournaments_record_conclusion AFTER UPDATE OF status ON public.tournaments FOR EACH ROW
      WHEN (NEW.status IN ('COMPLETED','CANCELLED') AND NEW.status IS DISTINCT FROM OLD.status)
      EXECUTE FUNCTION public.fn_tournament_record_conclusion();`);
  const close = read('_a_private_match_closes_through_the_receipted_cancellation.sql');
  s.play(close.slice(close.indexOf('DO $close$'), close.indexOf('END $close$;') + 12));
  return s;
}

let games = 0;
type Kind = 'spin' | 'heads_up' | 'invite';
/** A game with its host, and a friend admitted by the link. 'invite' holds seats in an ordinary Spin. */
function open(s: PromoStory, kind: Kind = 'spin', friendSits = false): string {
  games += 1;
  const id = `b0000000-0000-4000-8000-${String(games).padStart(12, '0')}`;
  const players = friendSits ? [HOST, FRIEND] : [HOST];
  s.play(`INSERT INTO tournaments(id, name, club_id, status, variant, tournament_type, max_players) VALUES ('${id}', 'Game', '${CLUB}',
      'REGISTERING', ${kind === 'heads_up' ? "'sng', 'SNG', 2" : "'spin', 'SPIN', 3"});
    INSERT INTO tables(id, tournament_id) VALUES ('${id}', '${id}');
    INSERT INTO accepted_event_operations VALUES ('tournament', '${id}');
    INSERT INTO private_game_holds(tournament_id, source_tournament_id, creator_user_id, invite_token, seats_held, exclusive, hold_seconds, hold_expires_at)
      VALUES ('${id}', '${id}', '${HOST}', '${id.replace(/-/g, '')}', 1, true, 600, now() + interval '10 minutes');
    INSERT INTO private_game_admissions(tournament_id, user_id) VALUES ('${id}', '${FRIEND}');
    ${kind === 'invite' ? '' : `INSERT INTO private_seat_first_matches(tournament_id, club_id, source_tournament_id, creator_user_id, format) VALUES ('${id}', '${CLUB}', '${id}', '${HOST}', '${kind}');`}
    INSERT INTO wallets VALUES ${players.map((p) => `('${p}', 95)`).join(',')} ON CONFLICT (user_id) DO UPDATE SET chips = 95;
    INSERT INTO table_seats VALUES ${players.map((p) => `('${id}', '${p}', NULL, now(), NULL)`).join(',')};
    INSERT INTO tournament_players VALUES ${players.map((p) => `('${id}', '${p}', 'registered')`).join(',')};`);
  return id;
}
const json = (s: PromoStory, sql: string) => JSON.parse(s.play(sql));
/** Every way a private match can end that is not its creator's own close. */
const ENDINGS: [string, Kind, (s: PromoStory, id: string) => void][] = [
  [
    'the 160 minute timeout',
    'spin',
    (s, id) => {
      s.play(
        `UPDATE table_seats SET joined_at = now() - interval '161 minutes' WHERE table_id = '${id}';`
      );
      expect(json(s, 'SELECT fn_spin_expire_unfilled(50);')).toMatchObject({
        expired: 1,
        failed: 0,
      });
    },
  ],
  [
    'the nightly close',
    'heads_up',
    (s) => {
      expect(
        json(s, "SELECT fn_daily_window_close_seat_first_lobbies(10, '2027-01-04T09:30:00Z');")
      ).toMatchObject({ closed: 1, failed: 0 });
    },
  ],
  [
    'an operator',
    'spin',
    (s, id) => void s.play(`SELECT atomic_cancel_tournament('${id}', '${STRANGER}');`),
  ],
  [
    'play to the end',
    'heads_up',
    (s, id) =>
      void s.play(`UPDATE tournaments SET status = 'RUNNING', started_at = now() WHERE id = '${id}';
    UPDATE tournament_players SET status = 'eliminated' WHERE tournament_id = '${id}';
    UPDATE table_seats SET left_at = now() WHERE table_id = '${id}'; UPDATE tournaments SET status = 'COMPLETED' WHERE id = '${id}';`),
  ],
  [
    'an ordinary game whose seats were held',
    'invite',
    (s, id) => {
      s.play(
        `UPDATE table_seats SET joined_at = now() - interval '161 minutes' WHERE table_id = '${id}';`
      );
      expect(json(s, 'SELECT fn_spin_expire_unfilled(50);')).toMatchObject({ expired: 1 });
    },
  ],
];
const rows = (s: PromoStory, id: string) =>
  s.play(`SELECT concat_ws(' ', COALESCE((SELECT status FROM private_seat_first_matches WHERE tournament_id = '${id}'), '-'),
    (SELECT status FROM private_game_holds WHERE tournament_id = '${id}'));`);

/** Everything a player or the engine can be told about a game, with its clock times taken out. */
function told(s: PromoStory, id: string) {
  const token = id.replace(/-/g, '');
  const as = (uid: string, call: string) =>
    json(s, `SET test.uid = '${uid}'; SELECT COALESCE(to_jsonb(${call}), 'null');`);
  const out: Record<string, unknown> = {};
  for (const [who, uid] of [
    ['host', HOST],
    ['friend', FRIEND],
    ['stranger', STRANGER],
  ]) {
    out[`${who} promise`] = as(uid, `fn_private_match_refund_promise('${id}')`);
    out[`${who} state`] = as(uid, `fn_private_game_hold_state('${id}', '${token}')`);
    out[`${who} link`] = as(uid, `fn_accept_private_game_invite('${id}', '${token}')`);
    out[`${who} no link`] = as(uid, `fn_accept_private_game_invite('${id}', NULL)`);
    out[`${who} entry`] = as(uid, `fn_private_game_entry_refusal('${id}', '${uid}')`);
    out[`${who} lobby`] = as(uid, `fn_private_seat_first_lobby_state('${CLUB}')`);
    out[`${who} close`] = as(uid, `fn_close_private_seat_first_match('${id}')`);
  }
  out.waits = json(s, 'SELECT to_jsonb(w) FROM fn_spin_fill_waits() w;');
  out.chips = s.play("SELECT string_agg(chips::text, ',' ORDER BY user_id) FROM wallets;");
  // The engine acts only on a hold that is live.
  out.held = json(
    s,
    `SELECT COALESCE(jsonb_agg(h), '[]') FROM jsonb_array_elements(fn_private_game_live_holds()) h WHERE (h->>'live')::boolean;`
  );
  return JSON.parse(
    JSON.stringify(out, (k, v) => (/_at$|_now$|^platform_frozen$/.test(k) ? undefined : v))
      .replaceAll(id, 'GAME')
      .replaceAll(token, 'TOKEN')
  );
}

describe('a private match ends with its game', () => {
  let old: PromoStory;
  let now: PromoStory;
  const before: Record<string, unknown> = {};
  const left: Record<string, string> = {};
  beforeAll(() => {
    old = production();
    for (const [what, kind, end] of ENDINGS) {
      const id = open(old, kind);
      end(old, id);
      left[what] = id;
      before[what] = told(old, id);
    }
    now = production();
    now.migrate(MIGRATION);
    carryForward(now, MIGRATION);
  }, 240_000);
  afterAll(() => {
    old?.stop();
    now?.stop();
  });

  it("the fault, with production's own trigger: every ending but the creator's left the rows behind", () => {
    expect(
      json(
        old,
        `SELECT jsonb_object_agg(proname, md5(pg_get_functiondef(oid))) FROM pg_proc
        WHERE proname IN (${Object.keys(PRODUCTION)
          .map((n) => `'${n}'`)
          .join(',')});`
      )
    ).toEqual(PRODUCTION);
    for (const [what, kind] of ENDINGS)
      expect(rows(old, left[what]), what).toBe(kind === 'invite' ? '- holding' : 'open holding');
    expect(json(old, 'SELECT fn_private_game_live_holds();')).toHaveLength(5);
  });

  it.each(ENDINGS)(
    '%s settles the match and its hold, and tells nobody anything new',
    (what, kind, end) => {
      const id = open(now, kind);
      end(now, id);
      expect(rows(now, id)).toBe(
        kind === 'invite'
          ? '- ended'
          : what === 'play to the end'
            ? 'played ended'
            : 'cancelled ended'
      );
      expect(told(now, id)).toEqual(before[what]);
      expect(json(now, 'SELECT fn_private_game_live_holds();')).toEqual([]);
    }
  );

  it('a refunded match is never refunded again, and is not blamed on its creator', () => {
    const id = open(now, 'spin', true);
    ENDINGS[0][2](now, id);
    expect(now.play("SELECT string_agg(chips::text, ',' ORDER BY user_id) FROM wallets;")).toBe(
      '100,100'
    );
    expect(
      json(now, `SET test.uid = '${HOST}'; SELECT fn_close_private_seat_first_match('${id}');`)
    ).toMatchObject({ already_closed: true, refunded_count: 0 });
    expect(json(now, 'SELECT fn_spin_expire_unfilled(50);')).toMatchObject({ expired: 0 });
    expect(now.play("SELECT string_agg(chips::text, ',' ORDER BY user_id) FROM wallets;")).toBe(
      '100,100'
    );
    expect(
      json(now, `SET test.uid = '${FRIEND}'; SELECT fn_private_match_refund_promise('${id}');`)
        .state
    ).toBe('refunded');
  });

  it("the creator's own close keeps its own words", () => {
    const id = open(now, 'spin', true);
    expect(
      json(now, `SET test.uid = '${HOST}'; SELECT fn_close_private_seat_first_match('${id}');`)
    ).toMatchObject({ ok: true, refunded_count: 2 });
    expect(rows(now, id)).toBe('closed cancelled');
    expect(
      json(now, `SET test.uid = '${FRIEND}'; SELECT fn_private_match_refund_promise('${id}');`)
        .state
    ).toBe('closed_by_creator');
  });

  it('a game still open, or being played, is left alone', () => {
    const waiting = open(now);
    now.play(`UPDATE tournaments SET name = 'Renamed' WHERE id = '${waiting}';`);
    const playing = open(now, 'heads_up', true);
    now.play(
      `UPDATE tournaments SET status = 'RUNNING', started_at = now() WHERE id = '${playing}';`
    );
    expect([rows(now, waiting), rows(now, playing)]).toEqual(['open holding', 'open holding']);
  });

  it('an ending that is undone undoes this with it', () => {
    const id = open(now);
    now.play(`BEGIN; SELECT atomic_cancel_tournament('${id}', NULL); ROLLBACK;`);
    expect(rows(now, id)).toBe('open holding');
  });

  it('the rows left behind are corrected once, and nothing else moves', () => {
    const waiting = open(old);
    const closed = open(old);
    old.play(`SET test.uid = '${HOST}'; SELECT fn_close_private_seat_first_match('${closed}');`);
    const rest = () =>
      old.play(`SELECT md5(string_agg(x, '|' ORDER BY x)) FROM (SELECT t::text x FROM tournaments t UNION ALL SELECT w::text FROM wallets w
        UNION ALL SELECT s::text FROM table_seats s UNION ALL SELECT p::text FROM tournament_players p UNION ALL SELECT a::text FROM accepted_event_operations a) q;`);
    const untouched = rest();
    old.migrate(MIGRATION);
    expect(rest()).toBe(untouched);
    for (const [what, kind] of ENDINGS)
      expect(rows(old, left[what]), what).toBe(
        kind === 'invite'
          ? '- ended'
          : what === 'play to the end'
            ? 'played ended'
            : 'cancelled ended'
      );
    expect([rows(old, waiting), rows(old, closed)]).toEqual(['open holding', 'closed cancelled']);
  });
});
