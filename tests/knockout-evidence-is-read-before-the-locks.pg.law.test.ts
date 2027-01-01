/**
 * LAW: knockout evidence is read before the finish takes its locks (2027-01-01).
 *
 * A mystery bounty event proves every knockout from before its bounties opened when it finishes,
 * from hands that are hours old: 4.2 seconds from disk for 1,148 of them, 0.6 once read. Other
 * players' rows were held all that time. The request that comes right before the finish now reads
 * the evidence first. This runs the real migration on the real function on PostgreSQL, and looks at
 * which locks are held at the moment the evidence is read.
 */
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { definitionIn, editsIn, installSince, replacementsIn } from './helpers/newestFunctionText';
import { postgresBin } from './helpers/postgresBin';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from './helpers/scratchPostgres';

const DIR = resolve(__dirname, '../supabase/migrations');
const read = (file: string) => readFileSync(join(DIR, file), 'utf8');
const NAME = 'fn_prepare_tournament_terminal_request';
const ORIGINAL = read('20261103115836_terminal_original_request_is_durable_before_settlement.sql');
const FIX = '20270101200501_knockout_evidence_is_read_before_the_finish_takes_its_locks.sql';
const from = ORIGINAL.indexOf(`CREATE FUNCTION public.${NAME}(`);
const shipped = ORIGINAL.slice(from, ORIGINAL.indexOf('$f$;', from) + 4);
if (from < 0) throw new Error(`${NAME} is no longer written in its original migration`);

const BIN = postgresBin();
const asRoot = process.getuid?.() === 0;
const socket = BIN ? scratchPostgresSocket() : '';
const scratch = mkdtempSync(resolve(tmpdir(), 'knockout-evidence-'));
if (asRoot) chmodSync(scratch, 0o777);
const data = resolve(scratch, 'data');
const env: NodeJS.ProcessEnv = {
  ...process.env,
  LC_ALL: 'C',
  PGHOST: socket,
  PGPORT: SCRATCH_POSTGRES_PORT,
  PGDATABASE: 'postgres',
  PGUSER: 'postgres',
  PGSSLMODE: 'disable',
};
const server = (cmd: string, args: string[]) =>
  execFileSync(
    asRoot ? 'runuser' : `${BIN}/${cmd}`,
    asRoot ? ['-u', 'nobody', '--', `${BIN}/${cmd}`, ...args] : args,
    { cwd: scratch, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
  );
const sql = (text: string) =>
  execFileSync(`${BIN}/psql`, ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1'], {
    env,
    input: text,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
  }).trim();

const EVENT = '00000000-0000-0000-0000-0000000000e1';
const WINNER = '00000000-0000-0000-0000-0000000000a1';
const GENERATION = '00000000-0000-0000-0000-0000000000c1';
const REQUEST = '00000000-0000-0000-0000-0000000000d1';
const identity = `'{"kind":"places","observedWinnerId":"${WINNER}","tournamentId":"${EVENT}"}'::jsonb`;

/** Each stand-in writes its name; the evidence also writes the locks its transaction holds. */
const WORLD = `
  CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN;
  CREATE SCHEMA smarter_private;
  CREATE TABLE public.calls(n serial, step text, held text);
  CREATE TABLE public.engine_tournament_leases(tournament_id uuid PRIMARY KEY, lease_generation uuid);
  CREATE TABLE public.tournaments(id uuid PRIMARY KEY, status text);
  CREATE TABLE public.tournament_terminal_settlements(tournament_id uuid);
  CREATE TABLE public.tournament_satellite_settlements(tournament_id uuid);
  CREATE TABLE smarter_private.tournament_terminal_requests(request_id uuid PRIMARY KEY, tournament_id uuid,
    original_request jsonb, original_generation uuid, current_generation uuid, phase text DEFAULT 'prepared');
  CREATE FUNCTION smarter_private.terminal_request_identity_valid(p jsonb) RETURNS boolean LANGUAGE sql AS
    $f$ SELECT p ? 'kind' $f$;
  CREATE FUNCTION smarter_private.assert_terminal_request_generation(p_event uuid, p_generation uuid) RETURNS void
    LANGUAGE plpgsql AS $f$ BEGIN
      INSERT INTO public.calls(step) VALUES ('lease');
      PERFORM 1 FROM public.engine_tournament_leases l
        WHERE l.tournament_id = p_event AND l.lease_generation = p_generation FOR KEY SHARE;
      IF NOT FOUND THEN RAISE EXCEPTION 'TOURNAMENT_MANAGER_FENCED'; END IF;
    END $f$;
  CREATE FUNCTION smarter_private.lock_terminal_request_lane(p jsonb) RETURNS void LANGUAGE plpgsql AS
    $f$ BEGIN INSERT INTO public.calls(step) VALUES ('lane'); PERFORM pg_advisory_xact_lock(530090, 1); END $f$;
  CREATE FUNCTION public.fn_bounty_candidate_completion_status_v1(p uuid) RETURNS jsonb LANGUAGE plpgsql AS
    $f$ BEGIN
      INSERT INTO public.calls(step, held) SELECT 'evidence', coalesce(string_agg(DISTINCT
          CASE WHEN l.locktype = 'advisory' THEN 'lane' ELSE l.relation::regclass::text END, ','), '')
        FROM pg_locks l WHERE l.pid = pg_backend_pid() AND (l.locktype = 'advisory'
          OR (l.locktype = 'relation' AND l.mode <> 'AccessShareLock' AND l.relation <> ALL
            (ARRAY['public.calls'::regclass, 'public.calls_n_seq'::regclass])));
      IF current_setting('test.broken', true) = 'on' THEN RAISE EXCEPTION 'evidence cannot be read'; END IF;
      RETURN jsonb_build_object('ok', current_setting('test.answer', true) IS DISTINCT FROM 'no');
    END $f$;
  INSERT INTO public.engine_tournament_leases VALUES ('${EVENT}', '${GENERATION}');
  INSERT INTO public.tournaments VALUES ('${EVENT}', 'RUNNING');`;

const RESET = `TRUNCATE public.calls RESTART IDENTITY; TRUNCATE smarter_private.tournament_terminal_requests;`;
const prepare = (request = identity, generation = GENERATION) =>
  `SELECT public.${NAME}('${REQUEST}', ${request}, '${generation}')`;
const steps = () => sql(`SELECT string_agg(step, ' ' ORDER BY n) FROM public.calls;`);
const fails = (text: string) => {
  try {
    sql(text);
    return 'accepted';
  } catch (e) {
    return /ERROR: {2}(.*)/.exec(String((e as { stderr?: string }).stderr))?.[1] ?? 'unread';
  }
};

describe.skipIf(!BIN)('knockout evidence is read before the finish takes its locks', () => {
  let answerBefore = '';
  let stepsBefore = '';
  beforeAll(() => {
    server('initdb', ['-D', data, '-U', 'postgres', '-A', 'trust']);
    showServerLogWhenStartFails(resolve(scratch, 'log'), () =>
      server('pg_ctl', [
        '-D',
        data,
        '-l',
        resolve(scratch, 'log'),
        '-o',
        scratchPostgresListenOptions(socket),
        '-w',
        'start',
      ])
    );
    sql(`${WORLD} ${shipped}
      REVOKE ALL ON FUNCTION public.${NAME}(uuid, jsonb, uuid) FROM PUBLIC;
      GRANT EXECUTE ON FUNCTION public.${NAME}(uuid, jsonb, uuid) TO service_role;`);
    answerBefore = sql(`${RESET} ${prepare()};`);
    stepsBefore = steps();
    sql(read(FIX));
    const later = installSince(NAME, FIX);
    if (later) sql(later);
  }, 60_000);
  afterAll(() => {
    try {
      server('pg_ctl', ['-D', data, '-m', 'immediate', 'stop']);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
      rmSync(socket, { recursive: true, force: true });
    }
  });

  it('reads the evidence first, with nothing held, and answers as before', () => {
    expect(stepsBefore, 'before the fix this call never read it').toBe('lease lane');
    expect(sql(`${RESET} ${prepare()};`)).toBe(answerBefore);
    expect(steps()).toBe('evidence lease lane');
    expect(sql(`SELECT held FROM public.calls WHERE step = 'evidence';`)).toBe('');
  });

  it('can see a lock when there is one, so an empty answer means none', () => {
    sql(`${RESET} BEGIN; SELECT pg_advisory_xact_lock(530090, 1);
      SELECT 1 FROM public.engine_tournament_leases FOR KEY SHARE; ${prepare()}; COMMIT;`);
    expect(sql(`SELECT held FROM public.calls WHERE step = 'evidence';`).split(',')).toEqual(
      expect.arrayContaining(['engine_tournament_leases', 'lane'])
    );
  });

  it('a refusal in the evidence does not decide here: the finish decides under its own locks', () => {
    expect(sql(`${RESET} SET test.answer = 'no'; ${prepare()};`)).toBe(answerBefore);
  });

  it('a repeat is the same request, and a wrong identity or an old manager is still refused', () => {
    expect(sql(`${RESET} ${prepare()}; ${prepare()};`).split('\n')).toEqual([
      answerBefore,
      answerBefore,
    ]);
    expect(fails(`${RESET} ${prepare(`'{}'::jsonb`)};`)).toBe('invalid original terminal request');
    expect(steps(), 'a wrong identity reads nothing').toBe('');
    expect(fails(`${RESET} ${prepare(identity, WINNER)};`)).toBe('TOURNAMENT_MANAGER_FENCED');
  });

  it('evidence that cannot be read is an error, never a silent pass', () => {
    expect(fails(`${RESET} SET test.broken = 'on'; ${prepare()};`)).toBe('evidence cannot be read');
    expect(sql(`SELECT count(*) FROM smarter_private.tournament_terminal_requests;`)).toBe('0');
  });

  it.each(['fn_mystery_bounty_settle', 'fn_finalize_bounty_pool'])(
    '%s still proves the knockouts itself after it locks the event',
    (name) => {
      const proof = 'fn_bounty_candidate_completion_status_v1(p_tournament_id)';
      const files = readdirSync(DIR)
        .filter((f) => f.endsWith('.sql') && read(f).includes(name))
        .sort();
      const defined = files.filter((f) => definitionIn(read(f), name)).pop()!;
      const body = definitionIn(read(defined), name)!;
      const lock = body.search(/FROM public\.tournaments WHERE id=p_tournament_id FOR UPDATE/);
      expect(lock).toBeGreaterThan(0);
      expect(body.indexOf(proof)).toBeGreaterThan(lock);
      expect(body.slice(body.indexOf(proof))).toMatch(
        /v_candidate_status->>'ok' IS DISTINCT FROM 'true' THEN\s+RETURN/
      );
      // No edit made since may take it out.
      const removed = files
        .filter((f) => f > defined)
        .flatMap((f) => editsIn(read(f), name).flatMap(replacementsIn))
        .filter(({ from, to }) => from.includes('v_candidate_status') && !to?.includes(proof));
      expect(removed).toEqual([]);
    }
  );
});
