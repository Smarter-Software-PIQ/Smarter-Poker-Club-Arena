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
 * A STANDALONE CLUB RUNS THE SAME CASH STAKES AS MIDWAY (owner, 2026-12-31:
 * "TRULY A 1:1 CLONE"), on real isolated PostgreSQL.
 */
const ROOT = resolve(__dirname, '../..');
const DIR = resolve(ROOT, 'supabase/migrations');
const file = (end: string) =>
  readFileSync(resolve(DIR, readdirSync(DIR).find((f) => f.endsWith(end))!), 'utf8');
const MIG = file('_a_standalone_club_runs_the_same_cash_stakes_as_midway.sql');
const MIDWAY = 'fade0000-0000-0000-0000-000000000001';
const SOLO = 'c1000000-0000-4000-8000-000000000001';
const ARENA = 'd1000000-0000-4000-8000-000000000001';

/** Production's two rules, byte for byte, on 2026-12-31. The migration checks both md5s. */
const OLD_GUARD = `CREATE OR REPLACE FUNCTION public.fn_cash_game_max_stake_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_union uuid;
begin
  IF coalesce(NEW.enabled,false) AND NEW.variant IN ('flh','flo8') THEN
    IF NEW.sb<=5 AND NEW.bb<=10 THEN RETURN NEW; END IF;
    RAISE EXCEPTION USING errcode='22023',message='Fixed Limit Games Are Capped At 5/10 Blinds';
  END IF;

  -- Midway Union is unrestricted on cash stakes (owner order 2026-10-28)
  if coalesce(new.union_id, '00000000-0000-0000-0000-000000000000'::uuid) = 'fade0000-0000-0000-0000-000000000001'::uuid
     or coalesce(new.club_id, '00000000-0000-0000-0000-000000000000'::uuid) = 'fade0000-0000-0000-0000-000000000001'::uuid then
    return new;
  end if;

  select c.union_id into v_union from public.clubs c where c.id = new.club_id;
  if v_union = 'fade0000-0000-0000-0000-000000000001'::uuid then
    return new;
  end if;

  -- Cash games elsewhere are capped at 2.00/5.00 blinds
  if coalesce(new.enabled, false) and coalesce(new.bb, 0) > 5.00 then
    raise exception using errcode = '22023',
      message = 'Cash games are capped at 2.00/5.00 blinds';
  end if;
  return new;
end
$function$;`;
const OLD_KEY = `CREATE OR REPLACE FUNCTION public.fn_cash_game_category_key(p_club uuid, p_variant text, p_sb numeric, p_bb numeric)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT CASE WHEN p_club = 'fade0000-0000-0000-0000-000000000001'::uuid
    AND p_variant IN ('nlh','plo4','plo5','plo6','plo8')
    AND p_sb = 0.50 AND p_bb = 1.00 THEN 'half_one'
    ELSE public.fn_cash_stake_band(p_bb) END;
$function$;`;

const STUB = `
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE TABLE public.clubs (id uuid PRIMARY KEY, union_id uuid, is_platform boolean DEFAULT false);
INSERT INTO public.clubs VALUES ('${MIDWAY}', '${MIDWAY}', false), ('${SOLO}', NULL, false), ('${ARENA}', NULL, true);
CREATE TABLE public.cash_games (id uuid DEFAULT gen_random_uuid(), club_id uuid, union_id uuid,
  template_name text DEFAULT 'classic', variant text, sb numeric, bb numeric, enabled boolean DEFAULT true);
CREATE FUNCTION public.fn_cash_stake_band(p_bb numeric) RETURNS text LANGUAGE sql IMMUTABLE AS
  $$ SELECT CASE WHEN p_bb <= 0.5 THEN 'micro' WHEN p_bb <= 2 THEN 'low' WHEN p_bb <= 6 THEN 'mid' ELSE 'high' END $$;
${OLD_GUARD}
${OLD_KEY}
CREATE TRIGGER trg_cash_game_max_stake_guard BEFORE INSERT OR UPDATE ON public.cash_games
  FOR EACH ROW EXECUTE FUNCTION public.fn_cash_game_max_stake_guard();
CREATE UNIQUE INDEX cash_games_one_per_band_action_madness ON public.cash_games
  (club_id, template_name, variant, public.fn_cash_game_category_key(club_id, variant, sb, bb))
  WHERE enabled AND template_name IN ('action', 'madness');
`;

it('gives a standalone club every cash stake Midway has', () => {
  const bin = [
    '/opt/homebrew/opt/postgresql@17/bin',
    '/opt/homebrew/bin',
    '/usr/lib/postgresql/17/bin',
    '/usr/lib/postgresql/18/bin',
    '/usr/lib/postgresql/16/bin',
    '/usr/bin',
  ].find((dir) => ['initdb', 'pg_ctl', 'psql'].every((name) => existsSync(`${dir}/${name}`)));
  if (!bin) throw new Error('PostgreSQL binaries are required for the cash stakes regression');
  const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  const cache = asRoot ? tmpdir() : resolve(ROOT, 'node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const scratch = mkdtempSync(resolve(cache, 'cash-stakes-'));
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
  const game = (club: string, variant: string, sb: number, bb: number, template = 'classic') =>
    sql(
      `INSERT INTO public.cash_games (club_id, variant, sb, bb, template_name) VALUES ('${club}','${variant}',${sb},${bb},'${template}');`
    );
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
    // The defect: Midway opens it, a standalone club is refused.
    game(MIDWAY, 'nlh', 5, 10);
    expect(() => game(SOLO, 'nlh', 5, 10)).toThrow(/capped at 2.00\/5.00/);
    game(SOLO, 'nlh', 1, 2, 'madness');
    expect(() => game(SOLO, 'nlh', 0.5, 1, 'madness')).toThrow(/one_per_band/);

    sql(MIG);

    for (const [sb, bb] of [
      [5, 10],
      [10, 25],
      [25, 50],
      [50, 100],
    ]) {
      game(SOLO, 'nlh', sb, bb);
      game(MIDWAY, 'plo4', sb, bb);
    }
    // 0.50/1 beside 1/2, and still only one of each.
    game(SOLO, 'nlh', 0.5, 1, 'madness');
    expect(() => game(SOLO, 'nlh', 0.5, 1, 'madness')).toThrow(/one_per_band/);
    expect(() => game(SOLO, 'nlh', 1, 2, 'madness')).toThrow(/one_per_band/);
    // What is the same for everyone stays: Fixed Limit, and the Diamond Arena.
    for (const club of [SOLO, MIDWAY])
      expect(() => game(club, 'flh', 10, 20)).toThrow(/Fixed Limit Games Are Capped At 5\/10/);
    game(SOLO, 'flo8', 5, 10);
    expect(() => game(ARENA, 'nlh', 5, 10)).toThrow(/Diamond Arena Cash Games Are Capped At 2\/5/);
    game(ARENA, 'nlh', 2, 5);
    // The rules name no club, so a new difference cannot creep back in.
    expect(
      one(
        `SELECT count(*) FROM pg_proc WHERE proname IN ('fn_cash_game_max_stake_guard','fn_cash_game_category_key') AND prosrc ~* 'fade0000|union_id'`
      )
    ).toBe('0');
  } finally {
    if (started) run('pg_ctl', ['-D', data, '-m', 'immediate', 'stop']);
    rmSync(scratch, { recursive: true, force: true });
  }
}, 120_000);
