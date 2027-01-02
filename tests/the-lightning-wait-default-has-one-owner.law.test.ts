/**
 * LAW: THE LIGHTNING WAIT MINIMUM POOL HAS ONE DEFAULT (2026-12-31)
 *
 * Registry: docs/laws.d/the-lightning-wait-default-has-one-owner.md
 *
 * fn_lightning_config held its own copy of the default (3 x table size) and always
 * sent it, so raising the default in fn_lightning_latency_wait_min_pool (4 x table
 * size, 20261229191500) changed nothing (alerts 466700, 466701).
 */
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from './helpers/scratchPostgres';

const ROOT = resolve(__dirname, '..');
const MIGRATIONS = resolve(ROOT, 'supabase/migrations');
const FIX_NAME = '20261231211027_lightning_wait_minimum_pool_default_has_one_owner.sql';
const FIX = resolve(MIGRATIONS, FIX_NAME);
const read = (path: string): string => readFileSync(resolve(ROOT, path), 'utf8');

/** One function as the December 3 copy of production's schema holds it. */
function fromBootstrap(name: string): string {
  const sql = read('supabase/bootstrap/pokeriq-20261203.sql');
  const start = sql.indexOf(`CREATE FUNCTION public.${name}(`);
  if (start < 0) throw new Error(`${name} is not in the bootstrap`);
  const opening = /AS (\$\w*\$)/g;
  opening.lastIndex = start;
  const tag = opening.exec(sql)![1];
  const open = sql.indexOf(tag, start) + tag.length;
  return `${sql.slice(start, sql.indexOf(tag, open) + tag.length)};`;
}

function block(path: string, pattern: RegExp): string {
  const found = pattern.exec(read(path));
  if (!found) throw new Error(`${pattern} is not in ${path}`);
  return found[0];
}

const GAME = (n: number): string => `00000000-0000-4000-8000-00000000000${n}`;

describe('the Lightning wait minimum pool has one default', () => {
  it('no later migration writes a second copy of the default', () => {
    const copies = readdirSync(MIGRATIONS)
      .filter((name) => name.endsWith('.sql') && name > FIX_NAME)
      .filter((name) =>
        /'alert_latency_wait_min_pool',\s*(?:\d+\s*\*\s*v_size|\d+)\s*,/.test(
          readFileSync(resolve(MIGRATIONS, name), 'utf8')
        )
      );
    expect(copies).toEqual([]);
  });

  const bin = [
    '/opt/homebrew/opt/postgresql@17/bin',
    '/opt/homebrew/bin',
    '/usr/lib/postgresql/17/bin',
    '/usr/lib/postgresql/18/bin',
    '/usr/lib/postgresql/16/bin',
    '/usr/bin',
  ].find((dir) => ['initdb', 'pg_ctl', 'psql'].every((name) => existsSync(`${dir}/${name}`)));
  const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;

  describe.skipIf(!bin || asRoot)('on scratch PostgreSQL', () => {
    let scratch = '';
    let started = false;
    let env: NodeJS.ProcessEnv = {};
    const psql = (...args: string[]): string =>
      execFileSync(`${bin}/psql`, ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1', ...args], {
        env,
        encoding: 'utf8',
        stdio: 'pipe',
      }).trim();
    const sent = (n: number): string =>
      psql(
        '-c',
        `SELECT public.fn_lightning_config('${GAME(n)}') ->> 'alert_latency_wait_min_pool'`
      );
    const bodyMd5 = (): string =>
      psql(
        '-c',
        `SELECT md5(pg_get_functiondef('public.fn_lightning_config(uuid)'::regprocedure))`
      );

    beforeAll(() => {
      scratch = mkdtempSync(resolve(tmpdir(), 'lw-default-'));
      chmodSync(scratch, 0o700);
      const socket = scratchPostgresSocket();
      const log = resolve(scratch, 'pg.log');
      const data = resolve(scratch, 'data');
      env = {
        ...process.env,
        LC_ALL: 'C',
        PGHOST: socket,
        PGPORT: SCRATCH_POSTGRES_PORT,
        PGDATABASE: 'postgres',
      };
      execFileSync(
        `${bin}/initdb`,
        ['-D', data, '--auth=trust', '--no-locale', '--encoding=UTF8'],
        { env, stdio: 'pipe' }
      );
      showServerLogWhenStartFails(log, () =>
        execFileSync(
          `${bin}/pg_ctl`,
          ['-D', data, '-l', log, '-o', scratchPostgresListenOptions(socket), '-w', 'start'],
          { env, stdio: 'pipe' }
        )
      );
      started = true;
      psql(
        '-c',
        `CREATE TABLE public.cash_games (id uuid PRIMARY KEY, handedness integer, ruleset_snapshot jsonb);
         CREATE FUNCTION public.fn_cash_cluster_lightning_thresholds(p uuid) RETURNS jsonb
           LANGUAGE sql AS $$ SELECT '{"on":18,"off":12,"source":"default"}'::jsonb $$;
         INSERT INTO public.cash_games VALUES
           ('${GAME(1)}', 6, '{"lightning":{}}'),
           ('${GAME(2)}', 6, '{"lightning":{"alert_latency_wait_min_pool":25}}'),
           ('${GAME(3)}', 6, '{"lightning":{"alert_latency_wait_min_pool":0}}'),
           ('${GAME(4)}', 9, '{}');`
      );
      psql('-c', fromBootstrap('fn_lightning_config_number'));
      psql('-c', fromBootstrap('fn_lightning_config'));
      psql(
        '-c',
        block(
          'supabase/migrations/20261221174128_lightning_config_peak_afk_and_ring_expansion.sql',
          /DO \$patch_cfg\$[\s\S]*?\$patch_cfg\$;/
        )
      );
      psql(
        '-c',
        block(
          'supabase/migrations/20261229191500_todo12_non_engine_perf_cron_storage_and_provenance.sql',
          /CREATE OR REPLACE FUNCTION public\.fn_lightning_latency_wait_min_pool[\s\S]*?\$function\$;/
        )
      );
    }, 60_000);

    afterAll(() => {
      if (started) {
        execFileSync(`${bin}/pg_ctl`, ['-D', resolve(scratch, 'data'), '-m', 'immediate', 'stop'], {
          env,
          stdio: 'ignore',
        });
      }
      if (scratch) rmSync(scratch, { recursive: true, force: true });
    });

    it('a game with no number of its own gets the rule, and its own number still wins', () => {
      // Production's own body on 2026-12-31, and the fault: 18 where the rule says 24.
      expect(bodyMd5()).toBe('ea9d523a78c2569a81fa74489b5bd969');
      expect(sent(1)).toBe('18');
      expect(
        psql('-c', `SELECT public.fn_lightning_latency_wait_min_pool('{"handedness":6}')`)
      ).toBe('24');

      psql('-f', FIX);
      expect(sent(1)).toBe('24');
      expect(sent(2)).toBe('25');
      expect(sent(3)).toBe('0');
      expect(sent(4)).toBe('36');
      expect(psql('-c', `SELECT public.fn_lightning_config('${GAME(1)}') -> 'invalid'`)).toBe('[]');
    });

    it('installing it again changes nothing', () => {
      psql('-f', FIX);
      expect(bodyMd5()).toBe('469680066835b122b7b6c16efbc7a7cc');
    });

    it('changing the rule changes what every game is sent', () => {
      psql(
        '-c',
        `CREATE OR REPLACE FUNCTION public.fn_lightning_latency_wait_min_pool(p_cfg jsonb) RETURNS integer
           LANGUAGE sql IMMUTABLE AS $$ SELECT 7 $$`
      );
      expect(sent(1)).toBe('7');
      expect(sent(2)).toBe('25');
    });
  });
});
