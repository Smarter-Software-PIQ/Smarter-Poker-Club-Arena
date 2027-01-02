import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { overridesFromSnapshot } from '../../src/config/cashGames';
import { withScratchPostgres } from '../helpers/clubDoorsPostgres';

/**
 * AN OWNER OPENS A CLOSED GAME AGAIN (2027-01-02), on real isolated PostgreSQL. The two doors that
 * make a game stand here as what they are asked to make, so this proves what is asked of them: the
 * same game, once. The doors themselves have their own tests, and the live certificate opens a real
 * game again through all of them.
 */
const DIR = resolve(__dirname, '../../supabase/migrations');
const MIGRATION = readFileSync(
  resolve(DIR, readdirSync(DIR).find((name) => name.startsWith('20270102064222'))!),
  'utf8'
);
const id = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [OWNER, PLAYER, CLUB, GAME, TABLE, EVENT, SPIN, DAILY, SCHEDULE, BOARD, PLAYED] = [
  1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11,
].map(id);

const RULES = {
  min_buyin_bb: 50,
  max_buyin_bb: 150,
  stay_clock_min: 20,
  rejoin_window_min: 180,
  options: { is_private: true, action_time_seconds: 20 },
  // The template's own, which a form may not send.
  vpip_floor: 20,
  bombs: { enabled: false },
  kill: { mode: 'half', threshold_bb: 12 },
};
const FORM = {
  name: 'Sunday',
  type: 'mtt',
  buyIn: 5,
  maxPlayers: 40,
  blindStructure: [{ level: 1 }],
};

const SCHEMA = String.raw`
  CREATE SCHEMA auth; CREATE SCHEMA smarter_private;
  CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
  CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
    SELECT (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid $$;
  CREATE FUNCTION public.fn_caller_session_is_live() RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT coalesce(current_setting('app.signed_out', true), '') <> 'yes' $$;
  CREATE FUNCTION public.fn_can_create_games(c uuid, u uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT u = '${OWNER}' $$;
  CREATE TABLE public.cash_games(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), club_id uuid, name text, template_name text,
    variant text, sb numeric, bb numeric, handedness integer, ruleset_snapshot jsonb, must_move boolean,
    enabled boolean DEFAULT true, closed_at timestamptz);
  CREATE TABLE public.tables(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), club_id uuid, cluster_id uuid,
    status text DEFAULT 'waiting', is_deleted boolean, created_at timestamptz DEFAULT now());
  CREATE TABLE public.tournaments(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), club_id uuid, name text, status text,
    start_time timestamptz, max_players integer, schedule_id uuid);
  CREATE TABLE public.tournament_schedules(id uuid, club_id uuid, config jsonb);
  CREATE TABLE smarter_private.tournament_create_receipts(request_id uuid, actor_id uuid, club_id uuid, payload jsonb,
    tournament_id uuid, receipt jsonb);
  CREATE TABLE asked(door text, what jsonb);
  CREATE FUNCTION public.fn_set_cash_game_kill_settings(g uuid, mode text, bb integer) RETURNS jsonb LANGUAGE sql AS $$
    INSERT INTO asked VALUES ('kill', jsonb_build_object('mode', mode, 'bb', bb)) RETURNING what $$;
  CREATE FUNCTION public.fn_cash_game_create(p_club_id uuid, p_template text, p_variant text, p_sb numeric, p_bb numeric,
    p_handedness integer, p_overrides jsonb, p_name text, p_must_move boolean) RETURNS jsonb LANGUAGE plpgsql AS $$
    DECLARE g uuid; t uuid; BEGIN
      INSERT INTO asked VALUES ('cash', to_jsonb(ROW(p_template, p_variant, p_sb, p_bb, p_handedness, p_overrides, p_name, p_must_move)));
      IF EXISTS (SELECT 1 FROM cash_games WHERE club_id = p_club_id AND variant = p_variant AND sb = p_sb AND enabled) THEN
        RAISE EXCEPTION 'GAME_EXISTS: this club already runs it'; END IF;
      IF p_name = 'Refused' THEN RAISE EXCEPTION 'STAKES_INVALID: no'; END IF;
      INSERT INTO cash_games(club_id, name, template_name, variant, sb, bb, handedness, ruleset_snapshot, must_move)
        VALUES (p_club_id, p_name, p_template, p_variant, p_sb, p_bb, p_handedness, p_overrides, p_must_move) RETURNING id INTO g;
      INSERT INTO tables(club_id, cluster_id) VALUES (p_club_id, g) RETURNING id INTO t;
      RETURN jsonb_build_object('ok', true, 'game_id', g, 'table_id', t, 'name', p_name); END $$;
  CREATE FUNCTION public.fn_create_tournament_request(p_club_id uuid, p_config jsonb, p_request_id uuid, p_actor_id uuid)
    RETURNS jsonb LANGUAGE plpgsql AS $$
    DECLARE t uuid; BEGIN
      INSERT INTO asked VALUES ('event', p_config);
      IF p_config ->> 'name' = 'Too Late' THEN
        RETURN '{"success":false,"error":"tournament_start_outside_daily_hours"}'; END IF;
      INSERT INTO tournaments(club_id, name, status, start_time, max_players)
        VALUES (p_club_id, p_config ->> 'name', 'REGISTERING', (p_config ->> 'startTime')::timestamptz, (p_config ->> 'maxPlayers')::integer)
        RETURNING id INTO t;
      INSERT INTO smarter_private.tournament_create_receipts VALUES (p_request_id, p_actor_id, p_club_id, p_config, t, '{}');
      RETURN jsonb_build_object('success', true, 'tournament_id', t); END $$;
  INSERT INTO cash_games(id, club_id, name, template_name, variant, sb, bb, handedness, ruleset_snapshot, must_move, enabled, closed_at)
    VALUES ('${GAME}', '${CLUB}', 'Friday Game', 'classic', 'nlh', 1, 2, 6, '${JSON.stringify(RULES)}', false, false, now());
  INSERT INTO tables(id, club_id, cluster_id, status) VALUES ('${TABLE}', '${CLUB}', '${GAME}', 'closed');
  INSERT INTO tournaments(id, club_id, name, status, start_time, max_players, schedule_id) VALUES
    ('${EVENT}', '${CLUB}', 'Sunday Renamed', 'CANCELLED', now() + interval '3 hours', 60, NULL),
    ('${SPIN}', '${CLUB}', 'Spin', 'CANCELLED', now() - interval '1 day', 3, NULL),
    ('${DAILY}', '${CLUB}', 'Daily', 'CANCELLED', now() - interval '1 minute', NULL, '${SCHEDULE}'),
    ('${BOARD}', '${CLUB}', '1 Chip Spin', 'CANCELLED', now(), 3, NULL),
    ('${PLAYED}', '${CLUB}', 'Played', 'COMPLETED', now(), 9, NULL);
  INSERT INTO tournament_schedules VALUES ('${SCHEDULE}', '${CLUB}', '{"type":"mtt","buyIn":2,"maxPlayers":null}');
  INSERT INTO smarter_private.tournament_create_receipts(club_id, tournament_id, payload) VALUES
    ('${CLUB}', '${EVENT}', '${JSON.stringify(FORM)}'), ('${CLUB}', '${SPIN}', '{"type":"spin","maxPlayers":3}');`;

it('opens the same game with the same settings, once', () => {
  withScratchPostgres('open-again-', ({ sql, one }) => {
    sql(SCHEMA);
    sql(MIGRATION);
    const open = (kind: string, game: string, who = OWNER) =>
      JSON.parse(
        one(`SELECT set_config('request.jwt.claims', '{"sub":"${who}"}', false); SET ROLE authenticated;
             SELECT public.fn_open_game_again('${kind}', '${game}')`)
          .split('\n')
          .at(-1)!
      );
    sql('GRANT USAGE ON SCHEMA public TO authenticated');
    const asked = (door: string) =>
      JSON.parse(one(`SELECT coalesce(jsonb_agg(what), '[]') FROM asked WHERE door = '${door}'`));
    const count = (table: string) => Number(one(`SELECT count(*) FROM ${table}`));

    // Nobody but the people who may make a game here, and nothing is made.
    expect(open('table', TABLE, PLAYER)).toEqual({ ok: false, reason: 'not_authorized' });
    expect(open('tournament', EVENT, PLAYER).ok).toBe(false);
    expect(open('table', id(99)).reason).toBe('game_not_found');
    expect(count('asked')).toBe(0);

    const first = open('table', TABLE);
    expect(first).toMatchObject({ ok: true, already_open: false, name: 'Friday Game' });
    expect(first.id).not.toBe(TABLE);
    // The three the door takes another way, or not at all.
    const chosen = Object.fromEntries(
      Object.entries(RULES).filter(([key]) => !['kill', 'bombs', 'vpip_floor'].includes(key))
    );
    expect(Object.values(asked('cash')[0])).toEqual([
      ...['classic', 'nlh', 1, 2, 6],
      chosen,
      ...['Friday Game', false],
    ]);
    expect(asked('kill')).toEqual([{ mode: 'half', bb: 12 }]);

    // A second tap is answered with the game that is open.
    expect(open('table', TABLE)).toMatchObject({ ok: true, already_open: true, id: first.id });
    expect(count('cash_games')).toBe(2);
    // Closed by accident a second time, it opens again from either of its copies.
    sql(
      `UPDATE cash_games SET enabled = false, closed_at = now(); UPDATE tables SET status = 'closed';`
    );
    const second = open('table', TABLE);
    expect(second).toMatchObject({ ok: true, already_open: false });
    expect(open('table', first.id)).toMatchObject({ already_open: true, id: second.id });
    // The same stakes opened by hand in the meantime: said, and nothing half made.
    sql(`INSERT INTO cash_games(id, club_id, name, variant, sb, enabled, closed_at) VALUES
           ('${id(20)}', '${CLUB}', 'Old', 'nlh', 1, false, now()), ('${id(21)}', '${CLUB}', 'Refused', 'plo4', 1, false, now());
         INSERT INTO tables(id, club_id, cluster_id, status) VALUES ('${id(22)}', '${CLUB}', '${id(20)}', 'closed'),
           ('${id(23)}', '${CLUB}', '${id(21)}', 'closed'), ('${id(24)}', '${CLUB}', NULL, 'closed');`);
    expect(open('table', id(22))).toEqual({ ok: false, reason: 'same_game_open' });
    expect(() => open('table', id(23))).toThrow(/STAKES_INVALID/);
    expect(open('table', id(24)).reason).toBe('not_on_record');

    // A tournament: the form he sent, with the name, size and start he last gave it.
    const event = open('tournament', EVENT);
    expect(event).toMatchObject({ ok: true, already_open: false, name: 'Sunday Renamed' });
    const [form] = asked('event');
    expect(form).toMatchObject({ ...FORM, name: 'Sunday Renamed', maxPlayers: 60 });
    expect(Date.parse(form.startTime) - Date.now()).toBeGreaterThan(2.9 * 3_600_000);
    expect(open('tournament', EVENT)).toMatchObject({ already_open: true, id: event.id });
    // One its recurring tournament posted, whose start has passed: five minutes from now.
    expect(open('tournament', DAILY)).toMatchObject({ ok: true, name: 'Daily' });
    const daily = asked('event')[1];
    expect(daily).toMatchObject({ type: 'mtt', buyIn: 2, maxPlayers: null });
    const wait = Date.parse(daily.startTime) - Date.now();
    expect(wait).toBeGreaterThan(3.5 * 60_000);
    expect(wait).toBeLessThanOrEqual(5 * 60_000);
    expect(open('tournament', SPIN).ok).toBe(true);

    expect(open('tournament', BOARD)).toEqual({ ok: false, reason: 'comes_back_by_itself' });
    expect(open('tournament', PLAYED)).toEqual({ ok: false, reason: 'already_played' });
    sql(`INSERT INTO tournaments(id, club_id, name, status, start_time) VALUES ('${id(30)}', '${CLUB}', 'Too Late', 'CANCELLED', now());
         INSERT INTO smarter_private.tournament_create_receipts(club_id, tournament_id, payload) VALUES ('${CLUB}', '${id(30)}', '{"type":"mtt"}');`);
    expect(open('tournament', id(30)).reason).toBe('tournament_start_outside_daily_hours');
    expect(
      one(
        `SELECT has_function_privilege('anon', 'public.fn_open_game_again(text,uuid)', 'EXECUTE')`
      )
    ).toBe('f');
    expect(
      one(
        `SELECT has_table_privilege('authenticated', 'smarter_private.games_opened_again', 'SELECT')`
      )
    ).toBe('f');
  });
}, 240_000);

it('sends exactly what the Add Table form sends, and no rule of the template', () => {
  // The door refuses a template's own rule when it is sent, so one key too many
  // would make every closed game impossible to open again.
  const form = Object.keys(overridesFromSnapshot({} as never)).sort();
  const sent = MIGRATION.match(
    /jsonb_strip_nulls\(jsonb_build_object\(\s*('min_[\s\S]*?)\)\),/
  )![1];
  expect([...sent.matchAll(/^\s*'(\w+)',/gm)].map((match) => match[1]).sort()).toEqual(form);
});
