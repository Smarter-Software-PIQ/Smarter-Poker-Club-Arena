import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { childLocale } from './helpers/childLocale';

/**
 * Every test file runs with a throwaway HOME.
 *
 * TEST-INFRA FIX 2026-12-10. Several law tests run a workflow step's own bash
 * with stubbed `ssh` and `gh`. Those steps begin with
 * `printf '%s\n' "$STANDBY_HOST_KEY" > ~/.ssh/known_hosts` and
 * `printf '%s\n' "$SSH_KEY" > ~/.ssh/standby`, which is right on a hosted
 * runner and, on a developer's machine, replaced the real
 * ~/.ssh/known_hosts with the fixture line `127.0.0.1 ssh-ed25519 AAAA` on
 * every pre-push (2026-12-08 15:12, 2026-12-10 04:35, 17:41 and 18:10 CST).
 * The engine and Backup host pins were lost each time, so `ssh ca-engine`
 * refused the host key until someone pinned it again.
 *
 * A child process inherits process.env, so pointing HOME at a temp directory
 * here keeps every `~` a test's child writes inside that directory. The real
 * value stays readable as CLUB_ARENA_TEST_REAL_HOME for a test that must read
 * (never write) something there. Law:
 * tests/a-test-never-writes-the-developers-home.law.test.ts
 */
if (!process.env.CLUB_ARENA_TEST_REAL_HOME) {
  const realHome = process.env.HOME ?? '';
  const testHome = mkdtempSync(join(tmpdir(), 'club-arena-test-home-'));
  mkdirSync(join(testHome, '.ssh'), { mode: 0o700 });
  // Git refuses to commit without an identity; tests that build scratch
  // repositories had been borrowing the developer's global one.
  writeFileSync(
    join(testHome, '.gitconfig'),
    '[user]\n\tname = Club Arena Tests\n\temail = tests@club-arena.invalid\n[init]\n\tdefaultBranch = main\n[safe]\n\tdirectory = *\n'
  );
  process.env.CLUB_ARENA_TEST_REAL_HOME = realHome;
  process.env.HOME = testHome;
  process.on('exit', () => {
    try {
      rmSync(testHome, { recursive: true, force: true });
    } catch {
      // Best effort: the operating system clears its temp directory.
    }
  });
}

// A named locale for every child (PostgreSQL 17 on macOS will not start
// without one). See tests/helpers/childLocale.ts.
Object.assign(process.env, childLocale(process.env, process.platform));
