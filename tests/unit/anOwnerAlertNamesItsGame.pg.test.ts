import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  chmodSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from '../helpers/scratchPostgres';

/**
 * AN OWNER ALERT NAMES ITS GAME (owner order, Dan, 2026-12-25), on real
 * isolated PostgreSQL.
 *
 * "1 MTT(s) past their start time and never started" reached the owner three
 * times in one day about one satellite and never named it. This installs the
 * migration on a scratch server and replays that day: the message, and the repeat
 * after an engine cutover. (Why the satellite could not start: #14513.)
 */
const ROOT = resolve(__dirname, '../..');
const DIR = resolve(ROOT, 'supabase/migrations');
const FILE = readdirSync(DIR).find((f) => f.endsWith('_an_owner_alert_names_its_game.sql'))!;
const MIG = readFileSync(resolve(DIR, FILE), 'utf8');
/** Owner order 2026-12-30: only games in his own clubs. */
const HIS = readFileSync(
  resolve(
    DIR,
    readdirSync(DIR).find((f) =>
      f.endsWith('_the_owner_hears_only_about_games_in_his_own_clubs.sql')
    )!
  ),
  'utf8'
);
/** The slow hand alert names only his own tables (2026-12-31). */
const SLOW = readFileSync(
  resolve(
    DIR,
    readdirSync(DIR).find((f) => f.endsWith('_a_slow_hand_alert_names_only_his_own_tables.sql'))!
  ),
  'utf8'
);
const OWNER = '47000000-0000-0000-0000-000000000001';
const UNION = 'fade0000-0000-0000-0000-000000000001';
const JOINED = 'c2000000-0000-0000-0000-000000000002';
const IN_UNION = 'c3000000-0000-0000-0000-000000000003';
const POW = 'e35a73f5-0de0-41e1-83ee-c40dcfef221f';

const CLUB = 'c1000000-0000-0000-0000-000000000001';
const THIRD = 'a3333333-3333-4333-8333-333333333333';
const SAT = '4522f699-8c6e-41bc-8751-004cf0085d4b';
const TARGET = '62a564de-12ca-4dfa-9b01-9bb4bbfec898';
const TABLE = '472b5757-280d-4e8b-a04d-bdc89bcee684';

const STUB = `
CREATE ROLE postgres SUPERUSER LOGIN; CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA smarter_private;
CREATE TABLE public.clubs (id uuid PRIMARY KEY, name text, owner_id uuid, union_id uuid);
CREATE TABLE public.unions (id uuid PRIMARY KEY, owner_id uuid);
CREATE TABLE public.club_members (club_id uuid, user_id uuid, status text, departed_at timestamptz);
CREATE TABLE public.profiles (id uuid PRIMARY KEY, is_horse boolean);
CREATE TABLE public.tournaments (
  id uuid PRIMARY KEY, name text, status text, variant text, tournament_type text DEFAULT 'MTT', format_contract text DEFAULT 'mtt-v2',
  club_id uuid, union_id uuid, start_time timestamptz, started_at timestamptz, created_at timestamptz DEFAULT now(),
  current_players integer DEFAULT 0, min_players integer DEFAULT 8, prize_pool numeric DEFAULT 0, buy_in_amount numeric, buy_in_fee numeric,
  satellite_target_id uuid, satellite_seats integer, late_reg_levels integer, rebuy_levels integer, late_reg_mins integer,
  is_rebuy boolean, is_reentry boolean, add_on_available boolean, on_break boolean, addon_period_ends_at timestamptz);
CREATE TABLE public.tournament_players (tournament_id uuid, user_id uuid, status text);
CREATE TABLE public.hand_history (tournament_id uuid, created_at timestamptz);
CREATE TABLE public.tables (id uuid PRIMARY KEY, name text, club_id uuid, tournament_id uuid, status text);
CREATE TABLE public.ca_diamond_arena_owner_closure (closed boolean, club_id uuid);
CREATE TABLE smarter_private.tournament_abort_targets (tournament_id uuid, settled_at timestamptz);
CREATE TABLE smarter_private.ca_table_stall_watch (table_id uuid, first_seen_at timestamptz, ms_since_progress bigint,
  intended_reason text, people_waiting boolean, tournament_id uuid);
CREATE FUNCTION public.fn_ca_tournament_demand_start(uuid, timestamptz) RETURNS timestamptz LANGUAGE sql AS $$ SELECT $2 $$;
CREATE FUNCTION public.fn_ca_operator_floor_park_holds(uuid, uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
CREATE FUNCTION public.fn_ca_new_tournament_starts_blocked() RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
CREATE FUNCTION public.fn_ca_stall_watch_confirms_people_stuck() RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
CREATE FUNCTION public.fn_tournament_management_readiness_for_row(p jsonb) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('state','ready','overlay_required',greatest(0, s.g - (p->>'prize_pool')::numeric),
    'current_place_pool',p->>'prize_pool','satellite_seat_guarantee',s.g,'effective_guarantee',s.g)
    FROM (SELECT COALESCE((SELECT (t.buy_in_amount+t.buy_in_fee)*(p->>'satellite_seats')::integer
                             FROM public.tournaments t WHERE t.id=(p->>'satellite_target_id')::uuid),0) AS g) s $$;
CREATE FUNCTION public.fn_ca_owner_page_kind(p_source text, p_alertname text, p_severity text) RETURNS text LANGUAGE sql AS $$
  SELECT CASE WHEN p_source='financial-alerts-backfill' THEN 'hand_delay'
              WHEN p_alertname='SomethingElse' THEN NULL WHEN p_alertname='TournamentDayHeld' THEN 'stage_held' ELSE 'dealing' END $$;
CREATE TABLE public.ca_owner_page_state (kind text PRIMARY KEY, last_firing_at timestamptz, last_paged_at timestamptz,
  held_since_page integer DEFAULT 0, pages_sent bigint DEFAULT 0, window_started_at timestamptz, pages_in_window integer DEFAULT 0);
INSERT INTO public.ca_owner_page_state(kind) VALUES ('dealing'),('hand_delay'),('stage_held');
CREATE TABLE public.ca_incident_recipients (user_id uuid, scope text, active boolean, senior boolean);
INSERT INTO public.ca_incident_recipients VALUES ('${OWNER}','platform',true,true);
CREATE TABLE public.bell (title text, message text, link text);
CREATE FUNCTION public.fn_raise_notification(uuid,text,text,text,text,jsonb) RETURNS void LANGUAGE sql AS $$ INSERT INTO public.bell VALUES ($3,$4,$5) $$;
CREATE TABLE public.messenger (n bigserial, content text);
CREATE FUNCTION smarter_private.reliability_owner_conversation() RETURNS uuid LANGUAGE sql AS $$ SELECT gen_random_uuid() $$;
CREATE TABLE smarter_private.reliability_settings (id boolean, system_sender_id uuid);
CREATE FUNCTION public.fn_send_message_once(uuid,uuid,uuid,text,text,jsonb) RETURNS jsonb LANGUAGE sql AS $$
  INSERT INTO public.messenger(content) VALUES ($4) RETURNING '{}'::jsonb $$;
CREATE TABLE public.operational_alert_events (id bigserial PRIMARY KEY, source text, alertname text, severity text, payload jsonb);

INSERT INTO public.unions VALUES ('${UNION}','${OWNER}');
INSERT INTO public.clubs VALUES ('${CLUB}','Midway Union','${OWNER}',NULL), ('${JOINED}','Joined Club',gen_random_uuid(),NULL),
  ('${IN_UNION}','Union Club',gen_random_uuid(),'${UNION}'), ('${POW}','POW poker',gen_random_uuid(),NULL);
INSERT INTO public.club_members VALUES ('${JOINED}','${OWNER}','active',NULL), ('${POW}','${OWNER}','active',now());
INSERT INTO public.tournaments (id,name,status,club_id,buy_in_amount,buy_in_fee,start_time)
  VALUES ('${TARGET}','Sunday 200 Deep Stack','SCHEDULED','${CLUB}',180,20,now()+interval '2 days');
INSERT INTO public.tournaments (id,name,status,variant,club_id,start_time,current_players,min_players,prize_pool,buy_in_amount,buy_in_fee,
    satellite_target_id,satellite_seats,late_reg_levels,rebuy_levels,late_reg_mins,is_rebuy,is_reentry,add_on_available)
  VALUES ('${SAT}','Satellite Into Sunday 200 Deep Stack','REGISTERING','satellite','${CLUB}',now()-interval '7 hours 52 minutes',19,9,427.50,22.50,2.50,
    '${TARGET}',3,9,12,0,true,true,true);
INSERT INTO public.profiles SELECT ('00000000-0000-0000-0000-'||lpad(g::text,12,'0'))::uuid, g > 1 FROM generate_series(1,19) g;
INSERT INTO public.tournament_players SELECT '${SAT}', id, 'registered' FROM public.profiles;
INSERT INTO public.tables VALUES ('${TABLE}','PLO4 1/2 Classic','${CLUB}',NULL,'running');
CREATE FUNCTION public.fn_ca_a_real_alert_reaches_the_owner() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$ BEGIN RETURN NULL; END $$;
CREATE TRIGGER zz_a_real_alert_reaches_the_owner AFTER INSERT ON public.operational_alert_events
  FOR EACH ROW EXECUTE FUNCTION public.fn_ca_a_real_alert_reaches_the_owner();
`;

it('names the stuck event to the owner once, and never loses a page', () => {
  const bin = [
    '/opt/homebrew/opt/postgresql@17/bin',
    '/opt/homebrew/bin',
    '/usr/lib/postgresql/17/bin',
    '/usr/lib/postgresql/18/bin',
    '/usr/lib/postgresql/16/bin',
    '/usr/bin',
  ].find((dir) => ['initdb', 'pg_ctl', 'psql'].every((name) => existsSync(`${dir}/${name}`)));
  if (!bin)
    throw new Error('PostgreSQL binaries are required for the named owner alert regression');
  const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  const cache = asRoot ? tmpdir() : resolve(ROOT, 'node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const scratch = mkdtempSync(resolve(cache, 'named-owner-alert-'));
  if (asRoot) chmodSync(scratch, 0o777);
  const socket = scratchPostgresSocket();
  const data = resolve(scratch, 'data');
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LC_ALL: 'C',
    PGHOST: socket,
    PGPORT: SCRATCH_POSTGRES_PORT,
    PGDATABASE: 'postgres',
    PGUSER: asRoot ? 'nobody' : process.env.USER || 'runner',
    PGSSLMODE: 'disable',
  };
  delete env.PGSERVICE;
  delete env.PGSERVICEFILE;
  const run = (cmd: string, args: string[], input?: string) => {
    const drop = asRoot && cmd !== 'psql';
    return execFileSync(
      drop ? 'runuser' : `${bin}/${cmd}`,
      drop ? ['-u', 'nobody', '--', `${bin}/${cmd}`, ...args] : args,
      {
        cwd: scratch,
        env,
        input,
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'pipe'],
      }
    );
  };
  const sql = (text: string) => run('psql', ['-X', '-v', 'ON_ERROR_STOP=1', '-q'], text);
  const one = (text: string) =>
    run('psql', ['-X', '-At', '-v', 'ON_ERROR_STOP=1', '-c', text]).trim();
  let started = false;
  try {
    run('initdb', ['-D', data, '-A', 'trust']);
    const log = resolve(scratch, 'postgres.log');
    showServerLogWhenStartFails(log, () =>
      run('pg_ctl', [
        '-D',
        data,
        '-l',
        log,
        '-o',
        scratchPostgresListenOptions(socket),
        '-w',
        'start',
      ])
    );
    started = true;
    sql(STUB);
    // The real migration; only its production pre-image check is left out,
    // because this server never held that image.
    const install = MIG.replace(/DO \$pre\$[\s\S]*?\$pre\$;/, '');
    expect(install).not.toBe(MIG);
    sql(install);
    // Its successor replaces both bodies whole, so only its pre-image check is left out.
    sql(`INSERT INTO public.tables VALUES (gen_random_uuid(),'POW Old','${POW}',NULL,'closed');`);
    const his = HIS.replace(/DO \$pre\$[\s\S]*?\$pre\$;/, '');
    expect(his).not.toBe(HIS);
    sql(his);
    expect(one("SELECT held_since_page FROM public.ca_owner_page_state WHERE kind='dealing'")).toBe(
      '0'
    );

    // 0. Another person's club is never his news (owner order 2026-12-30).
    const isHis = (club: string) =>
      one(`SELECT smarter_private.ca_club_is_the_owners('${club}', NULL)`);
    expect([CLUB, JOINED, IN_UNION, POW].map(isHis)).toEqual(['t', 't', 't', 'f']);

    // 1. The message says what, where, when, who and why, and links to it.
    const fire = (name: string, source = 'alertmanager', payload = '{}') =>
      sql(
        `INSERT INTO public.operational_alert_events(source,alertname,severity,payload) VALUES ('${source}','${name}','critical','${payload}');`
      );
    const last = () => one('SELECT content FROM public.messenger ORDER BY n DESC LIMIT 1');
    const sent = () => Number(one('SELECT count(*) FROM public.messenger'));
    const never =
      '{"alert":{"annotations":{"summary":"1 MTT(s) past their start time and never started"}}}';
    fire('TournamentNeverStarted', 'alertmanager', never);
    const text = last();
    for (const part of [
      'TOURNAMENT DID NOT START',
      'Satellite Into Sunday 200 Deep Stack (Midway Union)',
      '7 hours 52 minutes late',
      'Registered: 19 players, 1 of them real',
      'prize pool is 427.50 against 600 (3 seats) promised',
      `Open: https://smarter.poker/hub/club-arena/tournaments/${SAT}`,
    ])
      expect(text).toContain(part);
    expect(text).not.toContain('MTT(s)');
    // The push guard and the World Hub route the bell by this exact title.
    expect(one('SELECT title FROM public.bell')).toBe('Tables Have Stopped Dealing');
    expect(one('SELECT message FROM public.bell')).toContain(
      'Satellite Into Sunday 200 Deep Stack'
    );

    // 2. An engine cutover three hours later re-raises it: still one message.
    const age = (h: number) =>
      sql(
        `UPDATE public.ca_owner_page_state SET last_firing_at=now()-interval '${h} hours', last_paged_at=now()-interval '${h} hours' WHERE kind='dealing';`
      );
    age(4);
    fire('TournamentNeverStarted', 'alertmanager', never);
    expect(sent()).toBe(1);
    // The 12 hour reminder still comes, and says it repeated.
    age(13);
    fire('TournamentNeverStarted', 'alertmanager', never);
    expect(sent()).toBe(2);
    expect(last()).toContain('also fired 1 more time since the last message.');
    // A second stuck event is a different issue and does reach him.
    sql(`INSERT INTO public.tournaments (id,name,status,club_id,start_time,current_players,min_players)
           VALUES (gen_random_uuid(),'Nightly 35K (NLH)','REGISTERING','${CLUB}',now()-interval '30 minutes',2,4);`);
    age(4);
    fire('TournamentNeverStarted', 'alertmanager', never);
    expect(sent()).toBe(3);
    expect(last()).toContain('2 TOURNAMENTS DID NOT START');
    expect(last()).toContain('Nightly 35K (NLH) (Midway Union)');
    expect(last()).toContain('it has 0 of the 4 players it needs');

    // A held repeat never silences the next, different outage (2026-12-26 review).
    const state = (firing: string, paged: string) =>
      sql(
        `UPDATE public.ca_owner_page_state SET last_firing_at=now()-interval '${firing}', last_paged_at=now()-interval '${paged}', window_started_at=now()-interval '${paged}', pages_in_window=1 WHERE kind='dealing';`
      );
    state('4 hours', '4 hours');
    fire('TournamentNeverStarted', 'alertmanager', never);
    expect(sent()).toBe(3);
    fire('EngineDown', 'alertmanager', `{"summary":"The engine is down"}`);
    expect(sent()).toBe(4);
    expect(last()).toContain('GAME ENGINE IS NOT ANSWERING');
    // The outage message does not make the old events news again.
    fire('TournamentNeverStarted', 'alertmanager', never);
    expect(sent()).toBe(4);
    // A third event minutes after the last alert is news at once.
    sql(`INSERT INTO public.tournaments (id,name,status,club_id,start_time,current_players,min_players)
           VALUES ('${THIRD}','Morning Deep Stack (NLH)','REGISTERING','${CLUB}',now()-interval '20 minutes',2,4);`);
    fire('TournamentNeverStarted', 'alertmanager', never);
    expect(sent()).toBe(5);
    expect(last()).toContain('Morning Deep Stack (NLH)');
    // One of them starting leaves nothing new to say.
    sql(`UPDATE public.tournaments SET status='RUNNING' WHERE id='${THIRD}';`);
    state('4 hours', '4 hours');
    fire('TournamentNeverStarted', 'alertmanager', never);
    expect(sent()).toBe(5);

    sql(`DELETE FROM public.tournaments WHERE id='${THIRD}';`);

    // 3. A table alert names the table; other kinds lose the bare id. (Seven hours
    // on: after three pages in a day the route keeps its own six hour cooldown.)
    age(7);
    fire('TableStoppedDealing', 'ca-stall-watch', `{"table_id":"${TABLE}","summary":"x"}`);
    expect(last()).toContain('TABLE STOPPED DEALING\nPLO4 1/2 Classic (Midway Union) has stopped');
    fire(
      'fn_ca_hand_gap_watch',
      'financial-alerts-backfill',
      `{"summary":"Hands are slow","table_id":"${TABLE}"}`
    );
    expect(one('SELECT message FROM public.bell ORDER BY ctid DESC LIMIT 1')).toContain(
      'Table: PLO4 1/2 Classic (Midway Union).'
    );
    expect(last()).not.toContain('[table');
    age(7);
    sql(`INSERT INTO public.tournaments (id,name,status,club_id,start_time,started_at,current_players)
           VALUES ('${CLUB}','Happy Hour Bounty (NLH)','RUNNING','${CLUB}',now()-interval '3 hours',now()-interval '3 hours',12);
         INSERT INTO public.hand_history VALUES ('${CLUB}',now()-interval '2 hours'),('${CLUB}',now()-interval '40 minutes');`);
    fire('MttPlayStopped');
    expect(last()).toContain(
      'TOURNAMENT STOPPED DEALING\nHappy Hour Bounty (NLH) (Midway Union) is running with 12 players left and has dealt no hand for 40 minutes.'
    );
    age(7);
    fire('EngineDown', 'alertmanager', '{"summary":"Engine is down"}');
    expect(last()).toContain(
      'GAME ENGINE IS NOT ANSWERING\nEngine is down. This affects the whole floor'
    );

    // 3b. Owner order 2026-12-30: "do not give me random notification's from random
    // clubs I am not a part of". The event he was sent, alone: no bell, no Messenger,
    // and the page state is untouched, so it cannot delay an alert that is his.
    const counts = () =>
      one(
        `SELECT (SELECT count(*) FROM public.bell)||'/'||(SELECT count(*) FROM public.messenger)||'/'||(SELECT string_agg(s::text,';' ORDER BY s.kind) FROM public.ca_owner_page_state s)`
      );
    const POW_EVENT = 'a1a45032-0a35-4e5d-b298-8896d679b39c';
    const POW_TABLE = 'a2a45032-0a35-4e5d-b298-8896d679b39c';
    sql(`UPDATE public.tournaments SET status='FINISHED' WHERE status<>'SCHEDULED';
         INSERT INTO public.tournaments (id,name,status,club_id,start_time,started_at,current_players,min_players)
           VALUES ('${POW_EVENT}','Quickshop Bounty Run','REGISTERING','${POW}',now()-interval '16 minutes',NULL,1,3),
                  (gen_random_uuid(),'POW Main','RUNNING','${POW}',now()-interval '3 hours',now()-interval '3 hours',9,3);
         INSERT INTO public.tables VALUES ('${POW_TABLE}','POW NLH','${POW}',NULL,'running');`);
    sql(
      `UPDATE public.ca_owner_page_state SET last_firing_at=NULL, last_paged_at=NULL, window_started_at=NULL, pages_in_window=0, last_subject_key=NULL;`
    );
    const quiet = counts();
    fire('TournamentNeverStarted', 'alertmanager', never);
    fire('MttPlayStopped');
    fire('TableStoppedDealing', 'ca-stall-watch', `{"table_id":"${POW_TABLE}","summary":"x"}`);
    fire('TournamentDayHeld', 'ca-stall-watch', `{"tournament_id":"${POW_EVENT}","summary":"x"}`);
    expect(counts()).toBe(quiet);
    expect(one('SELECT count(*) FROM public.operational_alert_events')).not.toBe('0');
    // With one of his beside it, the message names his and never the other.
    sql(`UPDATE public.tournaments SET status='REGISTERING' WHERE id='${SAT}';`);
    fire('TournamentNeverStarted', 'alertmanager', never);
    expect(last()).toContain('TOURNAMENT DID NOT START\nSatellite Into Sunday 200 Deep Stack');
    expect(last()).not.toContain('POW');
    // An engine outage is the whole floor and still reaches him.
    age(13);
    fire('EngineDown', 'alertmanager', '{"summary":"Engine is down"}');
    expect(last()).toContain('GAME ENGINE IS NOT ANSWERING');

    // 3c. A slow hand alert is about the whole floor, so it is still sent, but the
    // slowest table is named and linked only when it is his.
    const slow = (table: string, name: string, tail: string) => {
      sql(`DELETE FROM public.bell; UPDATE public.ca_owner_page_state SET last_firing_at=NULL, last_paged_at=NULL,
             window_started_at=NULL, pages_in_window=0, held_since_page=0;`);
      const n = sent();
      const context = {
        kind: 'cash',
        shape: 'fold',
        table_id: table,
        sustained_minutes: 15,
        unintended_p95_ms: 900,
        budget_ms: 250,
        attribution: `Over budget in 15 min: 40 hands. Top table: ${name}.${tail}`,
      };
      fire(
        'fn_ca_hand_gap_watch',
        'financial-alerts-backfill',
        JSON.stringify({ original_event: { context } })
      );
      expect(sent()).toBe(n + 1);
      return last() + one('SELECT b::text FROM public.bell b');
    };
    const phase = ' Slowest phase: Fold (3001 ms).';
    const named = slow(POW_TABLE, 'POW 0.25/0.50 NLH', phase);
    expect(named).toContain('POW 0.25/0.50 NLH');
    expect(named).toContain(`/table/${POW_TABLE}`);
    // The real migration; only its production pre-image check is left out.
    const slowInstall = SLOW.replace(/ {2}IF md5\(v_def\)[\s\S]*?END IF;\n/, '');
    expect(slowInstall).not.toBe(SLOW);
    sql(slowInstall);
    for (const tail of [phase, '']) {
      const said = slow(POW_TABLE, 'POW 0.25/0.50 NLH', tail);
      expect(said).toContain('Cash Fold hands have been delayed for 15 minutes');
      expect(said).toContain(`Over budget in 15 min: 40 hands.${tail}`);
      for (const gone of ['POW', 'Top table', POW_TABLE, '[table'])
        expect(said).not.toContain(gone);
    }
    const mine = slow(TABLE, 'PLO4 1/2 Classic', phase);
    expect(mine).toContain('Top table: PLO4 1/2 Classic. Slowest phase');
    expect(mine).toContain(`/table/${TABLE}`);

    // 4. If naming the game fails, the page still goes out.
    const before = sent();
    sql('ALTER TABLE public.profiles RENAME TO profiles_gone;');
    age(13);
    fire('TournamentNeverStarted', 'alertmanager', never);
    expect(sent()).toBe(before + 1);
    expect(last()).toContain('1 MTT(s) past their start time and never started');
  } finally {
    if (started) run('pg_ctl', ['-D', data, '-m', 'immediate', 'stop']);
    rmSync(scratch, { recursive: true, force: true });
  }
}, 120_000);
