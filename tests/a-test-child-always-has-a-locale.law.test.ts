/**
 * LAW: EVERY CHILD A TEST STARTS HAS A NAMED LOCALE (2026-12-18).
 *
 * PostgreSQL 17 on macOS stops at startup ("postmaster became multithreaded
 * during startup ... Set the LC_ALL environment variable") when neither LC_ALL
 * nor LANG is set. An agent's shell sets neither, and a full local run on
 * 2026-12-18 lost nine native-PostgreSQL files to it while CI stayed green.
 * tests/setup.ts now names a locale for every worker (tests/helpers/childLocale.ts).
 * This proves the rule, proves the setup applies it, and on a machine with
 * PostgreSQL starts a real server from a locale-less environment.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join, posix, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { childLocale } from './helpers/childLocale';
import { scratchPostgresListenOptions, scratchPostgresSocket } from './helpers/scratchPostgres';

const ROOT = resolve(__dirname, '..');

const PG_BIN = [
  process.env.PG_BIN,
  '/opt/homebrew/opt/postgresql@17/bin',
  '/usr/lib/postgresql/17/bin',
].find((dir) => dir && ['initdb', 'pg_ctl'].every((f) => existsSync(join(dir, f))));

function withoutLocale(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env.LC_ALL;
  delete env.LANG;
  return env;
}

describe('every child a test starts has a named locale', () => {
  it('names one only when the caller named none, and never replaces one', () => {
    expect(childLocale({}, 'darwin')).toEqual({ LANG: 'en_US.UTF-8' });
    expect(childLocale({}, 'linux')).toEqual({ LANG: 'C.UTF-8' });
    // LC_CTYPE alone is what an ssh session carries; PostgreSQL still refuses it.
    expect(childLocale({ LC_CTYPE: 'UTF-8' }, 'darwin')).toEqual({ LANG: 'en_US.UTF-8' });
    expect(childLocale({ LANG: 'de_DE.UTF-8' }, 'darwin')).toBeNull();
    expect(childLocale({ LC_ALL: 'C' }, 'linux')).toBeNull();
  });

  it('the shared setup applies it, so every spawned child inherits it', () => {
    expect(readFileSync(join(ROOT, 'tests/setupProcess.ts'), 'utf8')).toMatch(
      /Object\.assign\(process\.env, childLocale\(process\.env, process\.platform\)\)/
    );
    expect(process.env.LC_ALL || process.env.LANG).toBeTruthy();
    const seen = execFileSync('sh', ['-c', 'printf %s "${LC_ALL:-$LANG}"'], { encoding: 'utf8' });
    expect(seen).not.toBe('');
  });

  it.skipIf(!PG_BIN)(
    'a real PostgreSQL starts from a locale-less shell once the rule is applied',
    () => {
      const env = withoutLocale();
      const dir = mkdtempSync(join(process.env.TMPDIR || '/tmp', 'locale-law-'));
      const socket = scratchPostgresSocket();
      const data = join(dir, 'data');
      const log = join(dir, 'pg.log');
      const fixed = { ...env, ...childLocale(env, process.platform) };
      try {
        execFileSync(join(PG_BIN!, 'initdb'), ['-D', data, '-A', 'trust', '-U', 'postgres'], {
          env: fixed,
          stdio: 'ignore',
        });
        const started = spawnSync(
          join(PG_BIN!, 'pg_ctl'),
          ['-D', data, '-l', log, '-o', scratchPostgresListenOptions(socket), '-w', 'start'],
          { env: fixed, encoding: 'utf8', timeout: 60_000 }
        );
        const serverLog = existsSync(log) ? readFileSync(log, 'utf8') : '';
        expect(started.status, `${started.stdout}${started.stderr}\n${serverLog}`).toBe(0);
        expect(serverLog).not.toMatch(/became multithreaded during startup/);
      } finally {
        spawnSync(join(PG_BIN!, 'pg_ctl'), ['-D', data, '-m', 'immediate', 'stop'], {
          env: { ...env, ...childLocale(env, process.platform) },
          stdio: 'ignore',
        });
        rmSync(dir, { recursive: true, force: true });
        rmSync(socket, { recursive: true, force: true });
      }
    },
    90_000
  );
});

describe('a local run names a missing owned temp folder before it starts', () => {
  it('warns on macOS without an SSD TMPDIR, and nowhere else', async () => {
    const { scratchWarning } = await import('./helpers/ownedScratch');
    expect(scratchWarning({}, 'darwin')).toMatch(/TMPDIR is unset/);
    expect(
      scratchWarning({ TMPDIR: posix.join('/', 'var', 'folders', 'x', 'T') }, 'darwin')
    ).toMatch(/AGENTS\.md/);
    expect(
      scratchWarning(
        { TMPDIR: '/Volumes/SmarterWork/agent-work/extreme-capacity/club-arena/tmp-x' },
        'darwin'
      )
    ).toBeNull();
    expect(
      scratchWarning({ RUNNER_TEMP: posix.join('/', 'home', 'runner', 'work', '_temp') }, 'darwin')
    ).toBeNull();
    expect(scratchWarning({}, 'linux')).toBeNull();
  });

  it('vitest.config.ts runs it once before any file', () => {
    expect(readFileSync(join(ROOT, 'vitest.config.ts'), 'utf8')).toMatch(
      /globalSetup:\s*\[\s*'tests\/helpers\/ownedScratch\.ts'/
    );
  });
});
