/**
 * LAW (2026-12-10): a test never writes the developer's home folder.
 *
 * Law tests that run a Backup workflow step's own bash (stubbed ssh and gh)
 * execute its first lines too: `printf ... > ~/.ssh/known_hosts` and
 * `printf ... > ~/.ssh/standby`. On the owner's Mac every pre-push replaced
 * the real ~/.ssh/known_hosts with the fixture line
 * `127.0.0.1 ssh-ed25519 AAAA` (2026-12-08 15:12, 2026-12-10 04:35, 17:41 and
 * 18:10 CST), dropping the engine and Backup host pins, so the cutover
 * custodian's `ssh ca-engine` refused the host key during the 7:00 PM cycle
 * check.
 *
 * tests/setupProcess.ts gives every test file a throwaway HOME. These cases prove
 * the child of a test writes there and nowhere else.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const HOME = process.env.HOME ?? '';

describe("LAW: a test never writes the developer's home folder", () => {
  it('HOME is a throwaway directory under the temp folder, not the account home', () => {
    expect(HOME).not.toBe('');
    expect(realpathSync(HOME).startsWith(realpathSync(tmpdir()))).toBe(true);
    expect(realpathSync(HOME)).not.toBe(realpathSync(userInfo().homedir));
    expect(process.env.CLUB_ARENA_TEST_REAL_HOME).toBeDefined();
    expect(process.env.CLUB_ARENA_TEST_REAL_HOME).not.toBe(HOME);
  });

  it('the exact lines the Backup steps run land in the throwaway HOME', () => {
    const marker = `law-${process.pid}-${Date.now()}`;
    const r = spawnSync(
      'bash',
      [
        '-c',
        'set -euo pipefail; install -m 700 -d ~/.ssh; printf \'%s\\n\' "$SSH_KEY" > ~/.ssh/standby; chmod 600 ~/.ssh/standby; printf \'%s\\n\' "$STANDBY_HOST_KEY" > ~/.ssh/known_hosts',
      ],
      { encoding: 'utf8', env: { ...process.env, SSH_KEY: 'fake-key', STANDBY_HOST_KEY: marker } }
    );
    expect(r.status, r.stderr).toBe(0);
    expect(readFileSync(join(HOME, '.ssh', 'known_hosts'), 'utf8')).toBe(`${marker}\n`);
    const real = join(userInfo().homedir, '.ssh', 'known_hosts');
    if (existsSync(real)) {
      expect(readFileSync(real, 'utf8')).not.toContain(marker);
    }
  });

  it('the setup file is the one vitest loads, and it sets HOME before any test runs', () => {
    const config = readFileSync(resolve(__dirname, '..', 'vitest.config.ts'), 'utf8');
    // Both projects of the suite, with a page and without, start with it (2026-12-25).
    for (const file of ['setup', 'setupNoPage']) {
      expect(config).toContain(`setupFiles: ['tests/${file}.ts']`);
      expect(readFileSync(resolve(__dirname, `${file}.ts`), 'utf8')).toMatch(
        /^import '\.\/setupProcess';/
      );
    }
    expect(config.match(/setupFiles:/g)).toHaveLength(2);
    const setup = readFileSync(resolve(__dirname, 'setupProcess.ts'), 'utf8');
    expect(setup).toContain('process.env.HOME = testHome');
    expect(setup).toContain("mkdtempSync(join(tmpdir(), 'club-arena-test-home-'))");
  });
});
