/**
 * check-ui-dollar reads migration SQL from SQL_SINCE on, but a verified
 * byte-exact recording (a manifest row whose md5 the file matches) is history
 * like a file before SQL_SINCE: its bytes are what production already ran and
 * can never change, so its copy is judged on the live catalog and written in the
 * manifest row's liveVerdict. A file that is not a verified recording is still
 * read. docs/changelog/2026-12-17-installed-migrations-recorded-and-drift-tracked.md
 */
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { classifyMigration } from '../../scripts/ci/recording-only.mjs';
import { scanSql } from '../../scripts/ci/check-ui-dollar.mjs';

const ROOT = join(__dirname, '..', '..');
const RECORDING = 'supabase/migrations/20261214040354_commander_enroll_member_bundle_checkout.sql';

describe('a recording is judged on the live catalog, not by its file text', () => {
  it('the recording really carries the dollar sign the gate reads', () => {
    expect(scanSql(RECORDING, readFileSync(join(ROOT, RECORDING), 'utf8')).length).toBeGreaterThan(
      0
    );
  });

  it('it is a verified recording, and its manifest row names the live finding', () => {
    expect(classifyMigration(RECORDING, { repo: ROOT }).manifestMatched).toBe(true);
    const manifest = JSON.parse(
      readFileSync(join(ROOT, 'scripts/ci/recorded-migrations.manifest.json'), 'utf8')
    );
    const row = manifest.recordings.find((r: { file: string }) => r.file === RECORDING);
    expect(row.refusedBy.join(' ')).toContain('check-ui-dollar');
    expect(row.liveVerdict).toContain('commander_cash_transactions');
  });

  it('the gate passes the tree, and still reads every file that is not a verified recording', () => {
    const r = spawnSync(process.execPath, [join(ROOT, 'scripts/ci/check-ui-dollar.mjs')], {
      cwd: ROOT,
      encoding: 'utf8',
    });
    expect(r.status, r.stderr).toBe(0);
    const src = readFileSync(join(ROOT, 'scripts/ci/check-ui-dollar.mjs'), 'utf8');
    expect(src).toContain('.manifestMatched !== true');
    expect(src).toContain("from './recording-only.mjs'");
  }, 120_000);
});
