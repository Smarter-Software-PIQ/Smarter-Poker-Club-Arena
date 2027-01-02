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
 * A SHORT EVENT SAYS WHAT IT NEEDS (2026-12-30), on real isolated PostgreSQL:
 * the migration's own function, against the engine's refund rule.
 */
const ROOT = resolve(__dirname, '../..');
const DIR = resolve(ROOT, 'supabase/migrations');
const FILE = readdirSync(DIR).find((f) => f.endsWith('_a_short_event_says_what_it_needs.sql'))!;
const MIG = readFileSync(resolve(DIR, FILE), 'utf8');
/** 2027-01-02: a club outside a union waits for no fleet. */
const NOW_FILE = readdirSync(DIR).find((f) =>
  f.endsWith('_a_borrowed_horse_never_hides_a_refund_time.sql')
)!;
const NOW = readFileSync(resolve(DIR, NOW_FILE), 'utf8');

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [CLUB, HORSE_CLUB, UNION, ARENA, UNION_CLUB] = [id(1), id(2), id(3), id(4), id(5)];
const [ANN, BEN, HORSE] = [id(11), id(12), id(13)];
const EVENT = id(21);

const STUB = `
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE TABLE public.clubs (id uuid PRIMARY KEY, union_id uuid, asset text DEFAULT 'chips');
CREATE TABLE public.union_clubs (union_id uuid, club_id uuid);
CREATE TABLE public.profiles (id uuid PRIMARY KEY, is_horse boolean);
CREATE TABLE public.club_members (club_id uuid, user_id uuid, status text DEFAULT 'active');
CREATE TABLE public.tournaments (id uuid PRIMARY KEY, club_id uuid, union_id uuid,
  status text DEFAULT 'REGISTERING', format_contract text DEFAULT 'mtt-v2', min_players integer DEFAULT 3,
  prize_pool_finalized boolean DEFAULT false, start_time timestamptz NOT NULL);
CREATE TABLE public.tournament_players (tournament_id uuid, user_id uuid, status text DEFAULT 'registered');
CREATE FUNCTION public.fn_ca_can_read_tournament_roster(p uuid) RETURNS boolean LANGUAGE sql STABLE
  AS $$ SELECT coalesce(current_setting('test.reads', true), 'yes') <> 'no' $$;
INSERT INTO public.clubs VALUES ('${CLUB}', NULL, 'chips'), ('${HORSE_CLUB}', NULL, 'chips'), ('${UNION}', NULL, 'chips'),
  ('${ARENA}', NULL, 'diamonds'), ('${UNION_CLUB}', '${id(6)}', 'chips');
INSERT INTO public.profiles VALUES ('${ANN}', false), ('${BEN}', NULL), ('${HORSE}', true);
INSERT INTO public.club_members VALUES ('${CLUB}', '${ANN}', 'active'), ('${CLUB}', '${BEN}', 'active'),
  ('${ARENA}', '${ANN}', 'active'), ('${HORSE_CLUB}', '${HORSE}', 'suspended'),
  ('${UNION_CLUB}', '${HORSE}', 'active');
`;

it('says how many more it needs, and a refund time only when the refund rule applies', () => {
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
  const scratch = mkdtempSync(resolve(cache, 'short-event-'));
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
    sql(MIG);
    sql(NOW);
    /** "needed|minutes from start to refund", or '' when there is nothing to say. */
    const ask = (reads = 'yes') =>
      one(`SET test.reads='${reads}'; SET ROLE authenticated; SELECT n.players_needed || '|' ||
        coalesce((extract(epoch FROM n.refund_at - (SELECT now() - interval '5 minutes')) / 60)::int::text, 'none')
        FROM public.fn_ca_short_event_notice('${EVENT}') n`)
        .split('\n')
        .filter((line) => line !== 'SET')
        .join('');
    const event = (set = '', players: Array<[string, string?]> = [[ANN], [BEN]]) =>
      sql(`DELETE FROM public.tournament_players; DELETE FROM public.tournaments;
        INSERT INTO public.tournaments (id, club_id, start_time)
          VALUES ('${EVENT}', '${CLUB}', now() - interval '5 minutes');
        ${set ? `UPDATE public.tournaments SET ${set};` : ''}
        ${players
          .map(
            ([user, status = 'registered']) =>
              `INSERT INTO public.tournament_players VALUES ('${EVENT}', '${user}', '${status}');`
          )
          .join('\n')}`);

    // The event of December 30: two of three, nobody in the club to fill it.
    event();
    expect(ask()).toBe('1|30');
    expect(ask('no'), 'a caller who may not read the roster learns nothing').toBe('');
    expect(() =>
      one(`SET ROLE anon; SELECT * FROM public.fn_ca_short_event_notice('${EVENT}')`)
    ).toThrow(/permission denied/);

    // Filled, begun, dealt, seat-first, or not near its start: nothing to say.
    event('', [[ANN], [BEN], [HORSE]]);
    expect(ask()).toBe('');
    for (const set of [
      `status='RUNNING'`,
      `status='CANCELLED'`,
      `prize_pool_finalized=true`,
      `format_contract='spin-v1'`,
      `format_contract='sng-v1'`,
      `start_time=now() + interval '11 minutes'`,
    ]) {
      event(set);
      expect(ask(), set).toBe('');
    }
    event(`start_time=now() + interval '9 minutes'`);
    expect(ask()).toBe('1|44');

    // An entry that was withdrawn or eliminated is not an entrant.
    event('', [[ANN], [BEN, 'eliminated']]);
    expect(ask()).toBe('2|30');
    // Nobody entered: nobody to refund. Somebody already seated: not refunded.
    event('', []);
    expect(ask()).toBe('3|none');
    event('', [[ANN], [BEN, 'playing']]);
    expect(ask()).toBe('1|none');

    // The launch's field: three when unset, three for mtt-v2 whatever is written, two for mtt-v1.
    event('min_players=NULL');
    expect(ask()).toBe('1|30');
    event('min_players=8');
    expect(ask()).toBe('6|30');
    event('min_players=2');
    expect(ask(), 'the refund rule counts what is written, and two of two is not short').toBe(
      '1|none'
    );
    event(`min_players=2, format_contract='mtt-v1'`);
    expect(ask()).toBe('');

    // A club outside a union borrows its Horses and waits for none, whoever holds or held a member row there.
    event(`club_id='${HORSE_CLUB}'`);
    expect(ask(), 'a borrowed Horse hides no refund time').toBe('1|30');
    event(`club_id='${HORSE_CLUB}'`, [[ANN], [HORSE]]);
    expect(ask(), 'nor does one in the event itself').toBe('1|30');
    // A club of a union keeps its own, which can still fill it: no refund time, no reason.
    event(`club_id='${UNION_CLUB}'`);
    expect(ask()).toBe('1|none');
    // A union event draws on every club of the union, by either record of it.
    event(`union_id='${UNION}'`);
    expect(ask()).toBe('1|30');
    sql(`INSERT INTO public.union_clubs VALUES ('${UNION}', '${HORSE_CLUB}')`);
    expect(ask()).toBe('1|none');
    sql(`DELETE FROM public.union_clubs;
      UPDATE public.clubs SET union_id='${UNION}' WHERE id='${HORSE_CLUB}'`);
    expect(ask()).toBe('1|none');
    // The same club, outside the union event, is not its pool.
    event();
    expect(ask()).toBe('1|30');
    // Pools this read cannot know: the Diamond Arena and an event with no club.
    event(`club_id='${ARENA}'`);
    expect(ask()).toBe('1|none');
    event('club_id=NULL');
    expect(ask()).toBe('1|none');

    // The answer carries two columns and nothing else.
    expect(
      one(`SELECT pg_get_function_result('public.fn_ca_short_event_notice(uuid)'::regprocedure)`)
    ).toBe('TABLE(players_needed integer, refund_at timestamp with time zone)');
    expect(() => sql(MIG)).toThrow(/already exists/);
  } finally {
    if (started) run('pg_ctl', ['-D', data, '-m', 'immediate', 'stop']);
    rmSync(scratch, { recursive: true, force: true });
  }
}, 120_000);
