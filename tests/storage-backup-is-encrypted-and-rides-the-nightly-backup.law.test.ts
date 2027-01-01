/**
 * LAW: SUPABASE STORAGE IS BACKED UP, ENCRYPTED, AND THE BACKUP ADDS NO TIMER
 * (2026-12-11, restore readiness gap 1, docs/dr/STORAGE-BACKUP.md).
 *
 * Database backups and PITR hold no Storage object bytes; until this date the
 * 31 buckets had no copy anywhere but Supabase. The copy is
 * scripts/dr/storage_backup.py, run by .github/workflows/storage-backup.yml.
 * What this pins, each a way the backup could quietly become something else:
 *
 *  - it adds no schedule (CLAUDE.md 10.85): it rides the existing nightly
 *    Backup Engine schedule through workflow_run, bound to that file, this
 *    repository, main and the `schedule` event, or a manual dispatch;
 *  - its secrets come only through the main-only `ci-main` environment;
 *  - it encrypts to the committed PUBLIC key; no private key, passphrase or
 *    decrypt step is in the workflow or the repository;
 *  - it writes only under /var/lib/club-arena-storage-backup, never the
 *    standby's /var/lib/club-arena-standby, and deletes nothing;
 *  - it reads production in a read-only transaction and never writes to it;
 *  - it says when the host is running out of room, before the copy refuses
 *    (2026-12-28: 170 GB arrived in two days and nothing said so);
 *  - the fixture proof (scripts/dr/test_storage_backup.py) has a workflow that
 *    runs it on every change to the tool.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { decide, run } from '../scripts/ci/backup-space-alarm.mjs';

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
const WF_TEXT = read('.github/workflows/storage-backup.yml');
const WF = parse(WF_TEXT) as {
  on: Record<string, unknown>;
  jobs: Record<
    string,
    {
      if?: string;
      environment?: string;
      permissions?: Record<string, string>;
      steps: Array<{ id?: string; if?: string; run?: string }>;
    }
  >;
};
const TOOL = read('scripts/dr/storage_backup.py');
const PROOF = parse(read('.github/workflows/storage-backup-proof.yml')) as {
  on: { pull_request: { paths: string[] } };
  jobs: Record<string, { steps: Array<{ run?: string }> }>;
};
const KEY = read('scripts/dr/storage-backup-public-key.asc');
const runText = Object.values(WF.jobs)
  .flatMap((j) => j.steps.map((s) => s.run ?? ''))
  .join('\n');

describe('storage backup is encrypted and rides the nightly backup', () => {
  it('adds no timer: triggered only by the nightly Backup Engine run or by hand', () => {
    expect(Object.keys(WF.on).sort()).toEqual(['workflow_dispatch', 'workflow_run']);
    expect(WF_TEXT).not.toMatch(/^\s*schedule:/m);
    expect((WF.on.workflow_run as { workflows: string[] }).workflows).toEqual([
      'Backup Engine (Clone, Stage, Certify)',
    ]);
    const cond = WF.jobs.copy.if ?? '';
    for (const part of [
      "github.event.workflow_run.path == '.github/workflows/backup-engine.yml'",
      'github.event.workflow_run.head_repository.full_name == github.repository',
      "github.event.workflow_run.event == 'schedule'",
      "github.event.workflow_run.head_branch == 'main'",
    ])
      expect(cond).toContain(part);
  });

  it('a push run that only skips never replaces the nightly copy waiting in line', () => {
    expect(WF_TEXT).not.toMatch(/^concurrency:/m);
    expect((WF.jobs.copy as { concurrency?: unknown }).concurrency).toEqual({
      group: 'storage-backup',
      'cancel-in-progress': false,
    });
  });

  it('reads its secrets only through the main-only ci-main environment', () => {
    expect(WF.jobs.copy.environment).toBe('ci-main');
  });

  it('encrypts to the committed public key and holds no way to decrypt', () => {
    expect(KEY).toContain('-----BEGIN PGP PUBLIC KEY BLOCK-----');
    expect(KEY).not.toMatch(/PRIVATE KEY/);
    expect(runText).toContain('--recipient-file scripts/dr/storage-backup-public-key.asc');
    expect(WF_TEXT).not.toMatch(/--decrypt|GPG_PRIVATE|STORAGE_BACKUP_(PRIVATE|PASS)/);
    // plaintext only ever streams from the HTTP response into gpg's stdin
    expect(TOOL).toMatch(/encrypt_stream\(_chunks\(resp\)/);
  });

  it('writes only under its own directory on the Backup host and deletes nothing', () => {
    expect(WF_TEXT).toContain('BACKUP_ROOT: /var/lib/club-arena-storage-backup/current');
    expect(WF_TEXT).not.toContain('/var/lib/club-arena-standby');
    expect(TOOL).toContain("if not root.startswith('/var/lib/club-arena-storage-backup')");
    expect(TOOL).toContain("'--ignore-existing'");
    expect(TOOL).not.toMatch(/--delete|rm -rf|\bunlink\b.*self\.root/);
    expect(runText).not.toMatch(/\brm\s+-r/);
  });

  it('reads production in a read-only transaction and never writes to it', () => {
    expect(runText).toContain('default_transaction_read_only=on');
    expect(TOOL).toMatch(/def run_backup[\s\S]*?def run_restore/);
    const backupBody = TOOL.slice(TOOL.indexOf('def run_backup'), TOOL.indexOf('def run_restore'));
    expect(backupBody).not.toMatch(/put_object|create_bucket/);
    expect(runText).not.toMatch(/storage_backup\.py restore/);
  });

  it('reads the room left even when the copy fails, and somebody is told', async () => {
    const space = WF.jobs.copy.steps.find((s) => s.id === 'space');
    expect(space?.run).toContain('storage_backup.py space');
    expect(space?.if).toContain('!cancelled()');
    expect(WF.jobs.room.if).toContain("needs.copy.outputs.space != ''");
    expect(WF.jobs.room.permissions).toEqual({ contents: 'read', issues: 'write' });
    expect(WF.jobs.room.environment).toBeUndefined();

    const GIB = 1024 ** 3;
    const reading = (level: string) => ({
      level,
      free_bytes: 90 * GIB,
      floor_bytes: 40 * GIB,
      room_bytes: 50 * GIB,
      pace_bytes_a_day: 53 * GIB,
      added_7d_bytes: 159 * GIB,
      added_30d_bytes: 170 * GIB,
      biggest_bucket: 'academy-films',
      biggest_bucket_30d_bytes: 158 * GIB,
    });
    const issues: Array<{ number: number; title: string; body: string; state: string }> = [];
    const comments: string[] = [];
    const github = async (method: string, path: string, payload?: Record<string, string>) => {
      if (method === 'GET') return issues.filter((i) => i.state === 'open');
      if (path.endsWith('/comments')) comments.push(payload!.body);
      else if (method === 'POST')
        issues.push({ number: 1, state: 'open', title: payload!.title, body: payload!.body });
      else Object.assign(issues[0], payload);
      return {};
    };
    const read = (level: string) =>
      run({ GITHUB_REPOSITORY: 'o/r', READING: JSON.stringify(reading(level)) }, github);

    expect(await read('ok')).toBe('none');
    expect(await read('warning')).toBe('create');
    expect(await read('warning')).toBe('update');
    expect(comments).toHaveLength(0); // the same level never writes twice
    expect(await read('critical')).toBe('update');
    expect(comments).toHaveLength(1);
    expect(issues).toHaveLength(1);
    expect(issues[0].title).toContain('less than a week');
    expect(issues[0].body).toContain('At the pace now that is 0 days');
    expect(await read('ok')).toBe('close');
    expect(issues[0].state).toBe('closed');
    // "Could not tell" is never "enough room" (CLAUDE.md 10.86).
    expect(() => decide({ level: 'ok' }, null, '')).toThrow(/unknown/);
  });

  it('the fixture proof runs on every change to the tool', () => {
    for (const p of [
      'scripts/dr/storage_backup.py',
      'scripts/dr/test_storage_backup.py',
      'scripts/dr/storage-backup-public-key.asc',
    ])
      expect(PROOF.on.pull_request.paths).toContain(p);
    const steps = Object.values(PROOF.jobs).flatMap((j) => j.steps.map((s) => s.run ?? ''));
    expect(steps.join('\n')).toContain('-p test_storage_backup.py');
  });
});
