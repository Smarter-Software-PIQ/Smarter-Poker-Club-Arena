import { execFile, execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from './scratchPostgres';

/**
 * The owner alert route on a real, isolated PostgreSQL, built from the files
 * that installed it: the same function bodies production held on 2026-12-31
 * (the caller checks their md5s), with the tables they read cut to the columns
 * they use.
 */
const ROOT = resolve(__dirname, '../..');
const DIR = resolve(ROOT, 'supabase/migrations');
export const OWNER = '47000000-0000-4000-8000-000000000001';
export const HIS_CLUB = 'fade0000-0000-4000-8000-000000000001';
export const OTHER_CLUB = 'e35a73f5-0de0-41e1-83ee-c40dcfef221f';
export const PAGE = 'public.fn_ca_a_real_alert_reaches_the_owner()';
export const KIND = 'public.fn_ca_owner_page_kind(text,text,text)';
export const DRILL = 'public.fn_ca_alert_route_drill()';

export const migration = (prefix: string): string =>
  readFileSync(
    resolve(DIR, readdirSync(DIR).find((f) => f.startsWith(prefix) || f.endsWith(prefix))!),
    'utf8'
  );
const fixture = (name: string) =>
  readFileSync(resolve(ROOT, 'tests/fixtures/alert-route-drill', name), 'utf8');
/** One statement of a migration, from its first words to the end mark after them. */
const cut = (text: string, from: string, end: string) => {
  const at = text.indexOf(from);
  if (at < 0) throw new Error(`not in the migration: ${from}`);
  return text.slice(at, text.indexOf(end, at + from.length) + end.length);
};

/**
 * fn_ca_owner_page_kind as the newest migration defines it. A migration that
 * patches the installed text cannot be read here; the law
 * an-alert-that-reaches-the-owner-has-a-normal-state-row refuses one.
 */
export const newestPageKind = (): string => {
  const from = 'CREATE OR REPLACE FUNCTION public.fn_ca_owner_page_kind(';
  const file = readdirSync(DIR)
    .filter((f) => f.endsWith('.sql') && f.slice(0, 14) > '20261231081458')
    .sort()
    .reverse()
    .map((f) => readFileSync(resolve(DIR, f), 'utf8'))
    .find((text) => text.includes(from));
  if (!file) return `${fixture('fn_ca_owner_page_kind.126a136b.sql')};`;
  const text = file.slice(file.lastIndexOf(from));
  const tag = /\bAS\s+(\$\w*\$)/.exec(text)!;
  return `${text.slice(0, text.indexOf(tag[1], tag.index + tag[0].length))}${tag[1]};`;
};

export interface OwnerAlertRoute {
  /** One psql session that runs while the test goes on. */
  session: (text: string) => Promise<string>;
  sql: (text: string) => string;
  one: (text: string) => string;
  image: (signature: string) => string;
  stop: () => void;
}

export function startOwnerAlertRoute(name: string): OwnerAlertRoute {
  const bin = [
    '/opt/homebrew/opt/postgresql@17/bin',
    '/opt/homebrew/bin',
    '/usr/lib/postgresql/17/bin',
    '/usr/lib/postgresql/18/bin',
    '/usr/lib/postgresql/16/bin',
    '/usr/bin',
  ].find((dir) => ['initdb', 'pg_ctl', 'psql'].every((tool) => existsSync(`${dir}/${tool}`)));
  if (!bin) throw new Error('PostgreSQL binaries are required for the owner alert route');
  const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  const cache = asRoot ? tmpdir() : resolve(ROOT, 'node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const scratch = mkdtempSync(resolve(cache, `${name}-`));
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
    PGTZ: 'UTC',
  };
  delete env.PGSERVICE;
  delete env.PGSERVICEFILE;
  const run = (cmd: string, args: string[], input?: string) => {
    const drop = asRoot && cmd !== 'psql';
    return execFileSync(
      drop ? 'runuser' : `${bin}/${cmd}`,
      drop ? ['-u', 'nobody', '--', `${bin}/${cmd}`, ...args] : args,
      { cwd: scratch, env, input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }
    );
  };
  const sql = (text: string) => run('psql', ['-X', '-v', 'ON_ERROR_STOP=1', '-q'], text);
  const one = (text: string) =>
    run('psql', ['-X', '-At', '-v', 'ON_ERROR_STOP=1', '-c', text]).trim();
  let started = false;
  const stop = () => {
    if (started) {
      try {
        run('pg_ctl', ['-D', data, '-m', 'immediate', '-w', 'stop']);
      } catch {
        /* the scratch server is removed with its directory */
      }
    }
    rmSync(scratch, { recursive: true, force: true });
    rmSync(socket, { recursive: true, force: true });
  };
  try {
    // The encoding production has, so that text functions behave as installed.
    run('initdb', ['-D', data, '-A', 'trust', '-E', 'UTF8', '--locale=C']);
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
    sql(fixture('stubs.sql'));
    sql(fixture('game-stubs.sql'));
    const his = migration('20261231073213_');
    sql(
      cut(his, 'CREATE OR REPLACE FUNCTION smarter_private.ca_club_is_the_owners(', '$function$;')
    );
    sql(
      cut(his, 'CREATE OR REPLACE FUNCTION smarter_private.ca_owner_alert_subject(', '$function$;')
    );
    sql(`${fixture('fn_ca_owner_page_kind.126a136b.sql')};`);
    sql(`${fixture('ca_owner_settlement_blocked_subject.sql')};`);
    sql(
      cut(
        his,
        'CREATE OR REPLACE FUNCTION public.fn_ca_a_real_alert_reaches_the_owner(',
        '$function$;'
      )
    );
    sql(cut(migration('20261231081458_'), 'DO $patch$', '$patch$;'));
    sql(cut(migration('20261231171138_'), 'DO $patch$', '$patch$;'));
    const drill = migration('20261231081035_');
    sql(cut(drill, 'CREATE TABLE smarter_private.ca_alert_route_drills', ';'));
    sql(cut(drill, 'CREATE OR REPLACE FUNCTION public.fn_ca_alert_route_drill(', '$function$;'));
    // The hourly watch, captured from production on 2026-12-31.
    sql(`${fixture('fn_ca_guard_defs_watch.f933e6eb.sql')};`);
    sql(`CREATE TRIGGER zz_a_real_alert_reaches_the_owner AFTER INSERT ON public.operational_alert_events
           FOR EACH ROW WHEN (NEW.status = 'firing') EXECUTE FUNCTION public.fn_ca_a_real_alert_reaches_the_owner();
         INSERT INTO public.ca_incident_recipients VALUES ('${OWNER}', 'platform', true, true);
         INSERT INTO public.clubs VALUES ('${HIS_CLUB}', 'Midway Union', '${OWNER}', NULL), ('${OTHER_CLUB}', 'POW poker', gen_random_uuid(), NULL);`);
  } catch (error) {
    stop();
    throw error;
  }
  return {
    session: (text) =>
      new Promise((done, failed) => {
        const child = execFile(
          `${bin}/psql`,
          ['-X', '-At', '-v', 'ON_ERROR_STOP=1', '-q'],
          { cwd: scratch, env, encoding: 'utf8' },
          (error, out) => (error ? failed(error) : done(out.trim()))
        );
        child.stdin!.end(text);
      }),
    sql,
    one,
    image: (signature) => one(`SELECT md5(pg_get_functiondef('${signature}'::regprocedure))`),
    stop,
  };
}
