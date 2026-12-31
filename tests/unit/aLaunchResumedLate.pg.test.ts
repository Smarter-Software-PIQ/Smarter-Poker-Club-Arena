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
 * A LAUNCH RESUMED LATE STARTS WHEN IT RESUMES (2026-12-31), on real isolated
 * PostgreSQL. QUICKSHOP POKER 2027 claimed its launch at 4:05 PM Chicago and
 * completed it at 6:34 PM with its start three hours old, so an event with
 * minutes of late registration would have opened with entry already closed.
 */
const ROOT = resolve(__dirname, '../..');
const DIR = resolve(ROOT, 'supabase/migrations');
const MIG = readFileSync(
  resolve(
    DIR,
    readdirSync(DIR).find((f) =>
      f.endsWith('_a_launch_resumed_late_is_stamped_when_it_resumes.sql')
    )!
  ),
  'utf8'
);
const EVENT = '165a5cd9-7aea-497e-97c7-b361dcf4d1ef';
const SPIN = '265a5cd9-7aea-497e-97c7-b361dcf4d1ef';
const FIRST = '00000000-0000-4000-8000-000000000001';
const SECOND = '00000000-0000-4000-8000-000000000002';

/** Production's two functions, byte for byte, on 2026-12-31. */
const BEGIN_FN = `CREATE OR REPLACE FUNCTION public.fn_begin_tournament_launch_before_lease_generation(p_tournament_id uuid, p_launch_id uuid, p_started_at timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET statement_timeout TO '30s'
AS $function$
DECLARE
  v_existing public.tournament_launch_receipts%ROWTYPE;
  v_status text;
  v_tournament_started_at timestamptz;
  v_requested_started_at timestamptz := COALESCE(p_started_at, transaction_timestamp());
  v_cohort uuid[];
  v_free_buy_pause jsonb;
BEGIN
  /* FREE BUY START PAUSE (Dan, 2026-11-17 21:30 CT; 20261118163436): while the
     owner switch is ON a REGISTERING Free Buy is deferred, not launched. The
     answer is the quiet platform_frozen stand-down the engine already handles. */
  v_free_buy_pause := public.fn_ca_free_buy_start_pause_defers(p_tournament_id);
  IF v_free_buy_pause IS NOT NULL THEN
    RETURN v_free_buy_pause;
  END IF;
  IF public.fn_ca_launch_tournament_start_refused(p_tournament_id) THEN
    RETURN jsonb_build_object('ok',false,'reason','operator_floor_parked');
  END IF;
  PERFORM pg_advisory_xact_lock_shared(530090, 1);

  IF p_tournament_id IS NULL OR p_launch_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_launch_request');
  END IF;

  SELECT * INTO v_existing
    FROM public.tournament_launch_receipts r
   WHERE r.tournament_id = p_tournament_id
   FOR UPDATE;
  IF FOUND THEN
    IF p_started_at IS NOT NULL
       AND v_existing.launch_id = p_launch_id
       AND v_existing.started_at IS DISTINCT FROM p_started_at THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'launch_request_mismatch');
    END IF;
    SELECT t.status, t.started_at INTO v_status, v_tournament_started_at
      FROM public.tournaments t
     WHERE t.id = p_tournament_id
     FOR UPDATE;
    IF NOT FOUND
       OR (v_existing.completed_at IS NULL AND v_status <> 'REGISTERING')
       OR (v_existing.completed_at IS NOT NULL
           AND (v_status <> 'RUNNING'
                OR v_tournament_started_at IS DISTINCT FROM v_existing.started_at)) THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'launch_receipt_state_mismatch');
    END IF;
    RETURN jsonb_build_object(
      'ok', true,
      'claimed', true,
      'launch_id', v_existing.launch_id,
      'replay', true,
      'started_at', v_existing.started_at,
      'completed', v_existing.completed_at IS NOT NULL,
      'status', v_status,
      'launch_player_ids', to_jsonb(v_existing.launch_player_ids)
    );
  END IF;

  IF public.fn_entry_purchases_frozen() THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'platform_frozen');
  END IF;

  SELECT t.status, t.started_at INTO v_status, v_tournament_started_at
    FROM public.tournaments t
   WHERE t.id = p_tournament_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'tournament_not_found');
  END IF;
  IF v_status <> 'REGISTERING' THEN
    RETURN jsonb_build_object(
      'ok', false,
      'reason', 'launch_status_changed',
      'status', v_status
    );
  END IF;
  IF v_tournament_started_at IS NOT NULL
     AND v_tournament_started_at IS DISTINCT FROM v_requested_started_at THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'launch_started_at_mismatch');
  END IF;

  INSERT INTO public.tournament_launch_receipts (
    tournament_id, launch_id, started_at, launch_player_ids
  ) VALUES (
    p_tournament_id, p_launch_id, v_requested_started_at,
    CASE WHEN public.fn_ca_tournament_recorded_format(p_tournament_id) IN ('mtt-v1','mtt-v2')
      THEN ARRAY(SELECT p.id FROM public.tournament_players p
        WHERE p.tournament_id=p_tournament_id AND p.status IN ('registered','playing')
        ORDER BY p.id)
      ELSE NULL END
  ) RETURNING launch_player_ids INTO v_cohort;

  RETURN jsonb_build_object(
    'ok', true,
    'claimed', true,
    'launch_id', p_launch_id,
    'replay', false,
    'started_at', v_requested_started_at,
    'completed', false,
    'launch_player_ids', to_jsonb(v_cohort)
  );
END;
$function$;`;
const GUARD_FN = `CREATE OR REPLACE FUNCTION public.trg_tournament_launch_receipt_is_immutable()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'tournament launch receipts cannot be deleted'
      USING ERRCODE = '55000';
  END IF;

  IF NEW.tournament_id IS DISTINCT FROM OLD.tournament_id
     OR NEW.launch_id IS DISTINCT FROM OLD.launch_id
     OR NEW.started_at IS DISTINCT FROM OLD.started_at
     OR NEW.claimed_at IS DISTINCT FROM OLD.claimed_at
     OR NEW.launch_player_ids IS DISTINCT FROM OLD.launch_player_ids THEN
    RAISE EXCEPTION 'tournament launch receipt identity is immutable'
      USING ERRCODE = '55000';
  END IF;

  IF OLD.completed_at IS NOT NULL THEN
    RAISE EXCEPTION 'completed tournament launch receipts are immutable'
      USING ERRCODE = '55000';
  END IF;

  /* Completion may set completed_at once, but cannot change its authority. */
  IF NEW.completed_at IS NOT NULL THEN
    IF NEW.lease_generation IS DISTINCT FROM OLD.lease_generation THEN
      RAISE EXCEPTION 'a tournament launch receipt generation cannot rotate during completion'
        USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
  END IF;

  /* Takeover adoption may rotate only the generation of an incomplete
     receipt, under the exact transaction-local marker set by begin. */
  IF NEW.lease_generation IS DISTINCT FROM OLD.lease_generation
     AND current_setting('app.atomic_tournament_launch_lease_adoption', true)
         = OLD.tournament_id::text || ':' || OLD.lease_generation::text || ':' || NEW.lease_generation::text THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'an incomplete tournament launch receipt may only rotate its lease generation during adoption'
    USING ERRCODE = '55000';
END;
$function$;`;

const STUB = `
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE FUNCTION public.fn_ca_free_buy_start_pause_defers(uuid) RETURNS jsonb LANGUAGE sql AS $$ SELECT NULL::jsonb $$;
CREATE FUNCTION public.fn_ca_launch_tournament_start_refused(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
CREATE FUNCTION public.fn_entry_purchases_frozen() RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
CREATE TABLE public.tournaments (id uuid PRIMARY KEY, status text, started_at timestamptz, format text);
CREATE FUNCTION public.fn_ca_tournament_recorded_format(p uuid) RETURNS text LANGUAGE sql
  AS $$ SELECT format FROM public.tournaments WHERE id=p $$;
CREATE TABLE public.tournament_players (id uuid, tournament_id uuid, status text);
CREATE TABLE public.hand_history (tournament_id uuid);
CREATE TABLE public.tournament_launch_receipts (tournament_id uuid PRIMARY KEY, launch_id uuid NOT NULL,
  started_at timestamptz NOT NULL, claimed_at timestamptz NOT NULL DEFAULT now(), completed_at timestamptz,
  lease_generation uuid, supply_version smallint, launch_player_ids uuid[]);
${BEGIN_FN}
${GUARD_FN}
CREATE TRIGGER tournament_launch_receipt_is_immutable BEFORE DELETE OR UPDATE
  ON public.tournament_launch_receipts FOR EACH ROW
  EXECUTE FUNCTION public.trg_tournament_launch_receipt_is_immutable();
`;

it('moves the start of an undealt launch to the attempt that resumes it, and nothing else', () => {
  const bin = [
    '/opt/homebrew/opt/postgresql@17/bin',
    '/opt/homebrew/bin',
    '/usr/lib/postgresql/17/bin',
    '/usr/lib/postgresql/18/bin',
    '/usr/lib/postgresql/16/bin',
    '/usr/bin',
  ].find((dir) => ['initdb', 'pg_ctl', 'psql'].every((name) => existsSync(`${dir}/${name}`)));
  if (!bin) throw new Error('PostgreSQL binaries are required for the resumed launch regression');
  const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  const cache = asRoot ? tmpdir() : resolve(ROOT, 'node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const scratch = mkdtempSync(resolve(cache, 'resumed-launch-'));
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
    /** Minutes between now and the start the launch answers with. */
    const begin = (launch: string, startedAt = 'NULL', event = EVENT) =>
      Number(
        one(`SELECT round(extract(epoch FROM now() - (public.fn_begin_tournament_launch_before_lease_generation(
          '${event}','${launch}',${startedAt})->>'started_at')::timestamptz)/60)`)
      );
    /** A launch claimed three hours ago that never completed. */
    const stuck = (event = EVENT, format = 'mtt-v2') =>
      sql(`ALTER TABLE public.tournament_launch_receipts DISABLE TRIGGER USER;
        DELETE FROM public.tournament_launch_receipts; DELETE FROM public.tournaments;
        DELETE FROM public.hand_history;
        INSERT INTO public.tournaments VALUES ('${event}','REGISTERING',NULL,'${format}');
        INSERT INTO public.tournament_launch_receipts (tournament_id,launch_id,started_at)
          VALUES ('${event}','${FIRST}',now()-interval '3 hours');
        ALTER TABLE public.tournament_launch_receipts ENABLE TRIGGER USER;`);
    stuck();
    expect(begin(SECOND), 'the defect: a new attempt keeps the old start').toBe(180);

    sql(MIG);
    stuck();
    expect(begin(SECOND)).toBe(0);
    expect(one('SELECT launch_id FROM public.tournament_launch_receipts')).toBe(FIRST);
    expect(
      one(`SELECT started_at > now()-interval '1 minute' AND claimed_at IS NOT NULL
        FROM public.tournament_launch_receipts`)
    ).toBe('t');

    // The same attempt asking again keeps the start it was given.
    stuck();
    expect(begin(FIRST)).toBe(180);
    // A field that has been dealt a hand started when it was dealt.
    stuck();
    sql(`INSERT INTO public.hand_history VALUES ('${EVENT}')`);
    expect(begin(SECOND)).toBe(180);
    // A Spin's draw is bound to its start.
    stuck(SPIN, 'spin-v1');
    expect(begin(SECOND, 'NULL', SPIN)).toBe(180);
    // A few minutes behind is an ordinary retry.
    stuck();
    sql(`ALTER TABLE public.tournament_launch_receipts DISABLE TRIGGER USER;
      UPDATE public.tournament_launch_receipts SET started_at=now()-interval '4 minutes';
      ALTER TABLE public.tournament_launch_receipts ENABLE TRIGGER USER;`);
    expect(begin(SECOND)).toBe(4);
    // A finished launch never moves.
    stuck();
    sql(`UPDATE public.tournament_launch_receipts SET completed_at=now();
      UPDATE public.tournaments SET status='RUNNING',
        started_at=(SELECT started_at FROM public.tournament_launch_receipts)`);
    expect(begin(SECOND)).toBe(180);

    // Nobody else can move a start, and the marker admits only a forward move.
    stuck();
    const refused = /identity is immutable|may only rotate/;
    expect(() => sql(`UPDATE public.tournament_launch_receipts SET started_at=now()`)).toThrow(
      refused
    );
    const marked = (set: string) => () =>
      sql(`BEGIN; SELECT set_config('app.atomic_tournament_launch_restart','${EVENT}:${FIRST}',true);
        UPDATE public.tournament_launch_receipts SET ${set}; COMMIT;`);
    expect(marked(`started_at=now()-interval '4 hours'`)).toThrow(refused);
    expect(marked(`started_at=now(), launch_id='${SECOND}'`)).toThrow(refused);
    expect(marked(`started_at=now(), completed_at=now()`)).toThrow(refused);
    expect(() => sql(`DELETE FROM public.tournament_launch_receipts`)).toThrow(/cannot be deleted/);
    expect(() => sql(MIG)).toThrow(/not the pinned text/);
  } finally {
    if (started) run('pg_ctl', ['-D', data, '-m', 'immediate', 'stop']);
    rmSync(scratch, { recursive: true, force: true });
  }
}, 120_000);
