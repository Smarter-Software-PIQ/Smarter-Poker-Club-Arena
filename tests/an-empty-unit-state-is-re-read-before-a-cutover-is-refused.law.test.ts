/**
 * LAW (2026-12-10): an empty unit state is re-read before a cutover is refused.
 *
 * The 07:00 CST cycle on 2026-12-10 was refused at admission with
 * "foreign runtime ownership is unreadable". unattended-upgrades re-executed
 * systemd at 06:34:41, and one second later refuse_foreign_floor_owner asked
 * newer_release_in_flight("any") for the unit states of the retained requests.
 * `systemctl show ... -p ActiveState --value` answered nothing, an empty state
 * fell into the catch-all arm of the case, and the function returned 2 on the
 * first read. Nothing was mutated, but the cycle was lost to one second.
 *
 * The apt timers are out of the release windows
 * (tests/a-systemd-reexec-never-refuses-an-engine-cutover.law.test.ts). This
 * law covers every other re-exec or daemon-reload: in the "any" mode an empty
 * ActiveState is re-read at most 5 times a call, 2 seconds apart (10 seconds,
 * one budget shared by every request on the host), and only then is it
 * unreadable. A state that is not empty is acted on at the first read.
 *
 * The real functions are cut out of the transaction script and run in bash
 * against a stubbed systemctl and a stubbed sleep.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const TRANSACTION = readFileSync(
  resolve(__dirname, '..', 'server/scripts/engine-release-transaction.sh'),
  'utf8'
);

function fn(name: string): string {
  const start = TRANSACTION.indexOf(`\n${name}() {\n`);
  expect(start, `${name} exists`).toBeGreaterThanOrEqual(0);
  const end = TRANSACTION.indexOf('\n}\n', start + 1);
  return TRANSACTION.slice(start + 1, end + 3);
}

const OTHER = 'a'.repeat(40);
const RE_READS = 5;
const PAUSE_SECONDS = 2;
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

type Outcome = {
  status: number | null;
  stdout: string;
  stderr: string;
  activeReads: number;
  sleeps: string[];
};

/**
 * `answers` is what systemctl says for ActiveState on each successive read;
 * the last entry repeats forever. "" is the empty answer of a re-exec and
 * "FAIL" is systemctl exiting non-zero with no output.
 */
function run(
  answers: string[],
  options: { requests?: number; call?: string; legacyDeadlineMs?: string } = {}
): Outcome {
  const root = mkdtempSync(join(tmpdir(), 'unit-state-reread-'));
  dirs.push(root);
  const requests = join(root, 'requests');
  mkdirSync(requests);
  for (let i = 1; i <= (options.requests ?? 1); i += 1) {
    writeFileSync(join(requests, `4854641897${i}-1.request`), `${OTHER}\nurl\nactor\n`);
  }
  const reads = join(root, 'reads');
  const sleeps = join(root, 'sleeps');
  writeFileSync(reads, '');
  writeFileSync(sleeps, '');
  const script = [
    'set -Eeuo pipefail',
    `REQUEST_ROOT='${requests}'; RUN_ID=48546418984-1; SHA=${'b'.repeat(40)}; REPO_DIR='${root}'`,
    `FLOOR_DISPOSITION=never-entered; LEGACY_ENTRY_DEADLINE_MS=${options.legacyDeadlineMs ?? '0'}`,
    `ANSWERS=(${answers.map((a) => `'${a}'`).join(' ')})`,
    'die() { echo "DIE: $*" >&2; exit 71; }',
    `sleep() { echo "$*" >> '${sleeps}'; }`,
    // The entry clock reads GNU `date +%s%3N`; a fixed clock keeps this portable.
    'date() { echo 1765371600000; }',
    'systemctl() {',
    '  local n answer',
    '  case "$*" in',
    '    *SubState*) echo running ;;',
    '    *ActiveState*)',
    `      n="$(wc -l < '${reads}')"; n=$((n))`,
    `      echo read >> '${reads}'`,
    '      [ "$n" -lt "${#ANSWERS[@]}" ] || n=$(( ${#ANSWERS[@]} - 1 ))',
    '      answer="${ANSWERS[$n]}"',
    '      [ "$answer" != FAIL ] || return 1',
    '      [ -z "$answer" ] || echo "$answer"',
    '      ;;',
    '  esac',
    '}',
    fn('legacy_entry_read'),
    fn('refuse_foreign_floor_owner'),
    fn('newer_release_in_flight'),
    options.call ?? 'refuse_foreign_floor_owner',
    'echo ADMITTED',
  ].join('\n');
  const result = spawnSync('bash', ['-c', script], { encoding: 'utf8', timeout: 20_000 });
  const lines = (path: string) => readFileSync(path, 'utf8').split('\n').filter(Boolean);
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
    activeReads: lines(reads).length,
    sleeps: lines(sleeps),
  };
}

describe('LAW: an empty unit state is re-read before a cutover is refused', () => {
  it('a state that is empty once or twice and then readable is acted on as if it had been readable', () => {
    for (const blanks of [1, 2, RE_READS]) {
      for (const blank of ['', 'FAIL']) {
        const quiet = run([...Array(blanks).fill(blank), 'inactive']);
        expect(quiet.stderr, `${blanks} x "${blank}"`).toBe('');
        expect(quiet.status).toBe(0);
        expect(quiet.stdout).toBe('ADMITTED\n');
        expect(quiet.activeReads).toBe(blanks + 1);
        expect(quiet.sleeps).toEqual(Array(blanks).fill(String(PAUSE_SECONDS)));
      }
    }
    // The owner that was hidden behind the empty read is still refused by name.
    const owner = run(['', '', 'active']);
    expect(owner.status).toBe(71);
    expect(owner.stderr).toContain(
      'fresh scheduled release cannot compete with active runtime owner 48546418971-1'
    );
    expect(owner.activeReads).toBe(3);
  });

  it('a state that stays empty still refuses fail closed, after a bounded number of reads', () => {
    for (const blank of ['', 'FAIL']) {
      const refused = run([blank]);
      expect(refused.status).toBe(71);
      expect(refused.stdout).toBe('');
      expect(refused.stderr).toContain('DIE: foreign runtime ownership is unreadable');
      expect(refused.activeReads).toBe(RE_READS + 1);
      expect(refused.sleeps).toEqual(Array(RE_READS).fill(String(PAUSE_SECONDS)));
    }
    // A state outside the known set is not empty: it is unreadable at once.
    const strange = run(['maintenance']);
    expect(strange.status).toBe(71);
    expect(strange.stderr).toContain('foreign runtime ownership is unreadable');
    expect(strange.activeReads).toBe(1);
    expect(strange.sleeps).toEqual([]);
  });

  it('a real foreign owner is refused at the first read, with no wait', () => {
    for (const state of ['active', 'activating', 'reloading', 'deactivating']) {
      const refused = run([state]);
      expect(refused.status, state).toBe(71);
      expect(refused.stderr).toContain(
        'fresh scheduled release cannot compete with active runtime owner 48546418971-1'
      );
      expect(refused.activeReads).toBe(1);
      expect(refused.sleeps).toEqual([]);
    }
    for (const state of ['inactive', 'failed']) {
      const admitted = run([state]);
      expect(admitted.status, state).toBe(0);
      expect(admitted.activeReads).toBe(1);
      expect(admitted.sleeps).toEqual([]);
    }
  });

  it('the wait is one budget for the whole call, however many requests the host retains', () => {
    // The December 10 host held nine retained requests, every one unreadable.
    const refused = run([''], { requests: 9 });
    expect(refused.status).toBe(71);
    expect(refused.stderr).toContain('foreign runtime ownership is unreadable');
    expect(refused.activeReads).toBe(RE_READS + 1);
    expect(refused.sleeps.length * PAUSE_SECONDS).toBeLessThanOrEqual(10);
    // Once systemd answers, the other eight are read once each.
    const admitted = run(['', '', 'inactive'], { requests: 9 });
    expect(admitted.status).toBe(0);
    expect(admitted.stdout).toBe('ADMITTED\n');
    expect(admitted.activeReads).toBe(2 + 9);
    expect(admitted.sleeps).toEqual(['2', '2']);
  });

  it('a spent legacy entry clock ends the wait at once, still fail closed', () => {
    const refused = run([''], { legacyDeadlineMs: '1' });
    expect(refused.status).toBe(71);
    expect(refused.stderr).toContain('foreign runtime ownership is unreadable');
    expect(refused.activeReads).toBe(1);
    expect(refused.sleeps).toEqual([]);
  });

  it('the newer-release question is unchanged: an empty state is read once and owns nothing', () => {
    const none = run([''], { call: 'newer_release_in_flight || echo "rc=$?"' });
    expect(none.status).toBe(0);
    expect(none.stdout).toBe('rc=1\nADMITTED\n');
    expect(none.activeReads).toBe(1);
    expect(none.sleeps).toEqual([]);
  });

  it('both refusing callers still treat anything but a clean "no owner" as unreadable', () => {
    expect(TRANSACTION.match(/die 'foreign runtime ownership is unreadable'/g)).toHaveLength(2);
    const body = fn('newer_release_in_flight');
    expect(body).toContain('*) [ "$mode" != any ] || return 2; continue ;;');
    expect(body).toContain(`[ "$((rereads+=1))" -gt ${RE_READS} ]`);
    expect(body).toContain(`do legacy_entry_read sleep ${PAUSE_SECONDS} || break; done`);
  });
});
