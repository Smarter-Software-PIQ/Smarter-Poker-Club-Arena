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
 * THE CHIP SUPPLY COUNTS THE EARLY BIRD BONUS (2026-12-30), on real isolated
 * PostgreSQL.
 *
 * QUICKSHOP POKER 2027: two players registered before the start and were seated
 * with 7,500 + 100 bonus chips. The third registered after it. The felt guard
 * compared 22,700 seated chips with a supply of 22,500 that never counted the
 * bonus, refused the third seat every eight seconds and the event never dealt.
 */
const ROOT = resolve(__dirname, '../..');
const DIR = resolve(ROOT, 'supabase/migrations');
const FILE = readdirSync(DIR).find((f) =>
  f.endsWith('_the_chip_supply_counts_the_early_bird_bonus.sql')
)!;
const MIG = readFileSync(resolve(DIR, FILE), 'utf8');

const EVENT = '165a5cd9-7aea-497e-97c7-b361dcf4d1ef';
const PLAIN = 'b0000000-0000-4000-8000-000000000001';

/** Production's function, byte for byte, on 2026-12-30 (md5 eedae6a3). */
const INSTALLED = `CREATE OR REPLACE FUNCTION public.fn_ca_tournament_chip_supply(p_tournament_id uuid)
 RETURNS numeric
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
 RETURN (
  SELECT COALESCE(r.entrants,0)*COALESCE(t.starting_chips,0)
       + COALESCE(r.rebuys,0)
         *COALESCE(NULLIF(t.rebuy_chips,0),t.starting_chips,0)
       + COALESCE(r.addons,0)
         *COALESCE(NULLIF(t.addon_chips,0),t.starting_chips,0)
       + COALESCE(a.chips,0)
    FROM public.tournaments t
    LEFT JOIN LATERAL (
      SELECT count(*) AS entrants,
             COALESCE(sum(GREATEST(COALESCE(tp.rebuys,0),0)),0) AS rebuys,
             count(*) FILTER (WHERE tp.add_on) AS addons
        FROM public.tournament_players tp
       WHERE tp.tournament_id=t.id
    ) r ON true
    LEFT JOIN public.tournament_felt_supply_acknowledgements a
           ON a.tournament_id = t.id
   WHERE t.id=p_tournament_id
 );
END;
$function$;`;

const STUB = `
CREATE ROLE service_role;
CREATE TABLE public.tournaments (id uuid PRIMARY KEY, start_time timestamptz, starting_chips integer,
  rebuy_chips integer, addon_chips integer, early_bird_enabled boolean, early_bird_chips integer);
CREATE TABLE public.tournament_players (tournament_id uuid, rebuys integer DEFAULT 0,
  add_on boolean DEFAULT false, registered_at timestamptz DEFAULT now());
CREATE TABLE public.tournament_felt_supply_acknowledgements (tournament_id uuid PRIMARY KEY, chips numeric);
INSERT INTO public.tournaments VALUES
  ('${EVENT}','2026-12-30 21:15Z',7500,7500,7500,true,100),
  ('${PLAIN}','2026-12-30 21:15Z',7500,7500,7500,false,100);
INSERT INTO public.tournament_players(tournament_id,registered_at)
  SELECT t.id, r FROM public.tournaments t,
    unnest(ARRAY['2026-12-30 20:05:55Z','2026-12-30 21:03:52Z','2026-12-30 22:05:11Z']::timestamptz[]) r;
${INSTALLED}
REVOKE ALL ON FUNCTION public.fn_ca_tournament_chip_supply(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fn_ca_tournament_chip_supply(uuid) TO service_role;
`;

it('counts the bonus each early registrant was given, and nothing else', () => {
  const bin = [
    '/opt/homebrew/opt/postgresql@17/bin',
    '/opt/homebrew/bin',
    '/usr/lib/postgresql/17/bin',
    '/usr/lib/postgresql/18/bin',
    '/usr/lib/postgresql/16/bin',
    '/usr/bin',
  ].find((dir) => ['initdb', 'pg_ctl', 'psql'].every((name) => existsSync(`${dir}/${name}`)));
  if (!bin)
    throw new Error('PostgreSQL binaries are required for the early bird supply regression');
  const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  const cache = asRoot ? tmpdir() : resolve(ROOT, 'node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const scratch = mkdtempSync(resolve(cache, 'early-bird-supply-'));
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
    const supply = (id: string) =>
      Number(one(`SELECT public.fn_ca_tournament_chip_supply('${id}')`));
    /** What the seat door puts down: 7,600, 7,600 and a late 7,500. */
    const felt = 22_700;

    expect(supply(EVENT), 'the defect: the third seat is over the supply').toBe(22_500);
    sql(MIG);
    expect(supply(EVENT)).toBe(felt);

    // An event without the bonus reads what it always read.
    expect(supply(PLAIN)).toBe(22_500);
    // The bonus is once per entry: a rebuy and an add-on add only their own chips.
    sql(`UPDATE public.tournament_players SET rebuys=1, add_on=true
          WHERE tournament_id='${EVENT}' AND registered_at='2026-12-30 20:05:55Z'`);
    expect(supply(EVENT)).toBe(felt + 15_000);
    // The acknowledged register still adds on top.
    sql(`INSERT INTO public.tournament_felt_supply_acknowledgements VALUES ('${EVENT}',2500)`);
    expect(supply(EVENT)).toBe(felt + 17_500);
    // Registering at the start instant earns no bonus, as at the doors (now() < start_time).
    sql(
      `INSERT INTO public.tournament_players(tournament_id,registered_at) VALUES ('${EVENT}','2026-12-30 21:15Z')`
    );
    expect(supply(EVENT)).toBe(felt + 17_500 + 7_500);
    // Installed once: the pinned preimage refuses a second run.
    expect(() => sql(MIG)).toThrow(/not the pinned text/);
  } finally {
    if (started) run('pg_ctl', ['-D', data, '-m', 'immediate', 'stop']);
    rmSync(scratch, { recursive: true, force: true });
  }
}, 120_000);
