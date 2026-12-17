/**
 * A file whose version production already holds is a recording of SQL that
 * already ran: the applier never sends it again, so the N-1 guard does not judge
 * it (the same rule plpgsql-check-changed.sh has followed since #12438). The
 * list is production's own, passed with --installed by the capture job, never
 * the pull request's. Eighteen Commander and World Hub recordings were refused
 * on 2026-12-17 for CHECK constraints production had held for days.
 * docs/changelog/2026-12-17-the-n-minus-1-guard-skips-what-production-holds.md
 */
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
// @ts-expect-error plain ESM helper
import { installedVersions, isAlreadyInstalled } from '../../scripts/ci/check-migration-n-minus-1-compat.mjs';

const ROOT = resolve(__dirname, '../..');
const CLI = join(ROOT, 'scripts/ci/check-migration-n-minus-1-compat.mjs');
const FILE = '20261213110317_expand_commander_tournament_types_for_template_library.sql';
const BREAKING =
  'ALTER TABLE public.commander_tournaments ADD CONSTRAINT commander_tournaments_tournament_type_check CHECK (tournament_type IN (\'a\'));\n';

function run(installed: string | null) {
  const dir = mkdtempSync(join(tmpdir(), 'n1-'));
  const mig = join(dir, 'mig');
  const repo = join(dir, 'repo');
  mkdirSync(mig);
  mkdirSync(join(repo, 'server', 'src'), { recursive: true });
  writeFileSync(join(repo, 'server', 'src', 'a.ts'), "db.from('commander_tournaments')\n");
  writeFileSync(join(mig, FILE), BREAKING);
  writeFileSync(join(dir, 'changed.txt'), `supabase/migrations/${FILE}\n`);
  const args = [CLI, '--mig-dir', mig, '--changed', join(dir, 'changed.txt'), '--repo', repo];
  if (installed !== null) {
    writeFileSync(join(dir, 'installed.txt'), installed);
    args.push('--installed', join(dir, 'installed.txt'));
  }
  return spawnSync(process.execPath, args, { encoding: 'utf8' });
}

describe('the N-1 guard and a version production already holds', () => {
  it('judges the file when production does not hold its version', () => {
    expect(run(null).status).toBe(1);
    expect(run('20261213110316\n').status).toBe(1);
  });

  it('does not judge a recording of a version production holds, and says so', () => {
    const r = run('20261213110317\n20261212163655\n');
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(`INSTALLED ${FILE}`);
  });

  it('an unreadable or empty list excuses nothing', () => {
    expect(installedVersions('/nonexistent/installed.txt').size).toBe(0);
    expect(isAlreadyInstalled(FILE, new Set())).toBe(false);
    expect(isAlreadyInstalled('not_a_version.sql', new Set(['20261213110317']))).toBe(false);
  });

  it('the rehearsal passes production\'s installed list, not the pull request\'s', () => {
    const wf = readFileSync(join(ROOT, '.github/workflows/window-migrations-install-before-merge.yml'), 'utf8');
    expect(wf).toContain('--repo . --installed "$INSTALLED"');
    // The one step, bounded by the next step's `- name:` line.
    const start = wf.indexOf('- name: Changed migrations preserve N-1 serving-engine compatibility');
    expect(start).toBeGreaterThan(0);
    const end = wf.indexOf('\n      - name:', start + 1);
    const step = wf.slice(start, end > start ? end : undefined);
    expect(step).toContain('INSTALLED: ${{ runner.temp }}/in/installed.txt');
    expect(step).toContain('--installed "$INSTALLED"');
  });
});
