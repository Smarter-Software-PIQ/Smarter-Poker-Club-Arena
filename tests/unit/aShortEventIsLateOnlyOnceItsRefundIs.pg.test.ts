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
 * A SHORT EVENT IS LATE ONLY ONCE ITS REFUND IS (2026-12-31), on real isolated
 * PostgreSQL. The engine refunds a standalone club's short event 30 minutes
 * past its start; the owner was still paged at 15.
 */
const ROOT = resolve(__dirname, '../..');
const DIR = resolve(ROOT, 'supabase/migrations');
const MIG = readFileSync(
  resolve(
    DIR,
    readdirSync(DIR).find((f) => f.endsWith('_a_short_event_is_late_only_once_its_refund_is.sql'))!
  ),
  'utf8'
);
const CLUB = 'e35a73f5-0de0-41e1-83ee-c40dcfef221f';

/** Production's function, byte for byte, on 2026-12-31 (md5 17dbce58). */
const INSTALLED = `CREATE OR REPLACE FUNCTION public.fn_ca_tournament_demand_start(p_tournament_id uuid, p_start_time timestamp with time zone)
 RETURNS timestamp with time zone
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT GREATEST(
           p_start_time,
           COALESCE((SELECT LEAST(COALESCE(h.released_at, h.hold_until), h.hold_until)
                       FROM public.tournament_demand_holds h
                      WHERE h.tournament_id = p_tournament_id
                        AND h.start_time = p_start_time), p_start_time));
$function$;`;

const STUB = `
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE TABLE public.tournament_demand_holds (tournament_id uuid, start_time timestamptz,
  released_at timestamptz, hold_until timestamptz);
CREATE TABLE public.clubs (id uuid PRIMARY KEY, asset text);
CREATE TABLE public.profiles (id uuid PRIMARY KEY, is_horse boolean);
CREATE TABLE public.club_members (club_id uuid, user_id uuid);
CREATE TABLE public.tournaments (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), club_id uuid, union_id uuid,
  format_contract text, min_players integer, start_time timestamptz);
CREATE TABLE public.tournament_players (tournament_id uuid, status text, registered_at timestamptz);
INSERT INTO public.clubs VALUES ('${CLUB}','chips');
INSERT INTO public.profiles VALUES ('00000000-0000-4000-8000-000000000001',false),
  ('00000000-0000-4000-8000-000000000002',true);
INSERT INTO public.club_members VALUES ('${CLUB}','00000000-0000-4000-8000-000000000001');
${INSTALLED}
`;

it('is due when its field filled, or when its refund is', () => {
  const bin = [
    '/opt/homebrew/opt/postgresql@17/bin',
    '/opt/homebrew/bin',
    '/usr/lib/postgresql/17/bin',
    '/usr/lib/postgresql/18/bin',
    '/usr/lib/postgresql/16/bin',
    '/usr/bin',
  ].find((dir) => ['initdb', 'pg_ctl', 'psql'].every((name) => existsSync(`${dir}/${name}`)));
  if (!bin) throw new Error('PostgreSQL binaries are required for the short event regression');
  const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  const cache = asRoot ? tmpdir() : resolve(ROOT, 'node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const scratch = mkdtempSync(resolve(cache, 'short-event-late-'));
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
    /** Minutes after its start that an event which started 20 minutes ago was due. */
    const due = (
      entrants: ReadonlyArray<[status: string, minutesAgo: number]>,
      { min = 3, format = 'mtt-v2', union = 'NULL' } = {}
    ) =>
      Number(
        one(`WITH t AS (INSERT INTO public.tournaments (club_id,union_id,format_contract,min_players,start_time)
            VALUES ('${CLUB}',${union},'${format}',${min},date_trunc('second',now())-interval '20 minutes') RETURNING *)
          SELECT id FROM t`)
          .split('\n')
          .slice(0, 1)
          .map((id) => {
            for (const [status, ago] of entrants)
              sql(
                `INSERT INTO public.tournament_players VALUES ('${id}','${status}',now()-interval '${ago} minutes')`
              );
            return one(`SELECT round(extract(epoch FROM
              public.fn_ca_tournament_demand_start(id,start_time)-start_time)/60) FROM public.tournaments WHERE id='${id}'`);
          })[0]
      );
    const two = [
      ['registered', 90],
      ['registered', 60],
    ] as const;
    expect(due([...two] as never), 'the defect: a short event reads as due at its start').toBe(0);

    sql(MIG);
    // Two of three: due at the refund.
    expect(due([...two] as never)).toBe(30);
    // The third entered 15 minutes late: due then, playing or finished alike.
    expect(due([...two, ['registered', 5]] as never)).toBe(15);
    expect(
      due([
        ['eliminated', 90],
        ['playing', 60],
        ['playing', 5],
      ])
    ).toBe(15);
    // Filled before its start: due at its start.
    expect(due([...two, ['registered', 40]] as never)).toBe(0);
    // Seated and stuck is a launch that is not working, and pages as before.
    expect(
      due([
        ['playing', 90],
        ['playing', 60],
      ])
    ).toBe(0);
    // Nobody entered, a union's event, another format: as before.
    expect(due([])).toBe(0);
    expect(due([...two] as never, { union: `gen_random_uuid()` })).toBe(0);
    expect(due([...two] as never, { format: 'sng-v1' })).toBe(0);
    // Two players are never a field, whatever the event says.
    expect(due([...two] as never, { min: 2 })).toBe(30);
    // The Diamond Arena, and any club with a horse to send.
    sql(`UPDATE public.clubs SET asset='diamonds'`);
    expect(due([...two] as never)).toBe(0);
    sql(`UPDATE public.clubs SET asset='chips';
      INSERT INTO public.club_members VALUES ('${CLUB}','00000000-0000-4000-8000-000000000002')`);
    expect(due([...two] as never)).toBe(0);
    // An event held for a person still answers with its hold.
    sql(`INSERT INTO public.tournaments (id,club_id,format_contract,min_players,start_time)
        VALUES ('00000000-0000-4000-8000-0000000000aa','${CLUB}','mtt-v2',3,'2026-12-01 00:00Z');
      INSERT INTO public.tournament_demand_holds
        VALUES ('00000000-0000-4000-8000-0000000000aa','2026-12-01 00:00Z',NULL,'2026-12-01 00:10Z')`);
    expect(
      one(`SELECT public.fn_ca_tournament_demand_start('00000000-0000-4000-8000-0000000000aa','2026-12-01 00:00Z')
        = '2026-12-01 00:10Z'::timestamptz`)
    ).toBe('t');
    expect(() => sql(MIG)).toThrow(/not the pinned text/);
  } finally {
    if (started) run('pg_ctl', ['-D', data, '-m', 'immediate', 'stop']);
    rmSync(scratch, { recursive: true, force: true });
  }
}, 120_000);

it("the refund the alert waits for is the engine's own", () => {
  const engine = readFileSync(
    resolve(ROOT, 'server/src/tournament/emptyPastStartEvent.ts'),
    'utf8'
  );
  expect(engine).toContain('EMPTY_PAST_START_CANCEL_AFTER_MS = 30 * 60 * 1000;');
  expect(MIG).toContain("e.start_time + interval '30 minutes'");
});
