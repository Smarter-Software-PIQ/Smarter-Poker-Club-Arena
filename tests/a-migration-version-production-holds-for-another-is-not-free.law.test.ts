/**
 * LAW: a migration version production already holds for ANOTHER migration is
 * not free (2026-12-18).
 *
 * Production's supabase_migrations.schema_migrations recorded
 * 20261219002107 "scheduled_job_watch" (installed outside the repo, no file)
 * in the same second scripts/new-migration.mjs reserved 20261219002107 for
 * PR #13716's fix. new-migration.mjs sees only this tree, main and the remote
 * branches; every installer path answers "does production hold this file?"
 * by version first (recorded-as-this-file.mjs); and the window rehearsal skips
 * a version in installed.txt as "never applied again". So the fix would have
 * merged and been answered ALREADY-APPLIED, and never run.
 *
 * Held by scripts/ci/check-migration-version-free-in-production.mjs, run by
 * the window rehearsal's ordinary job on production's own version|name rows.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  parseInstalledRows,
  productionVersionCollisions,
} from '../scripts/ci/check-migration-version-free-in-production.mjs';
import { rowIsThisFile, committedVersions } from '../scripts/ci/recorded-as-this-file.mjs';

const ROOT = resolve(__dirname, '..');
const THE_FIX =
  'supabase/migrations/20261219002107_im_back_on_a_lightning_anchor_with_no_pool_enters_the_pool.sql';
const PRODUCTION = parseInstalledRows(
  [
    '20261219002008|meta_compliance_callbacks',
    '20261219002107|scheduled_job_watch',
    '20261219002112|trivia_health_sees_horses_not_answering',
    'manual|training_api_indexes.sql',
  ].join('\n')
);

describe('a version production holds for another migration is not free', () => {
  it('the exact 2026-12-18 case: the installer would have called the fix already applied', () => {
    // The hazard, stated by the installer's own rule.
    expect(
      rowIsThisFile(
        THE_FIX,
        { version: '20261219002107', name: 'scheduled_job_watch' },
        committedVersions([THE_FIX])
      )
    ).toBe(true);
    // The gate refuses it before merge.
    const problems = productionVersionCollisions([THE_FIX], PRODUCTION);
    expect(problems).toHaveLength(1);
    expect(problems[0].version).toBe('20261219002107');
    expect(problems[0].recordedAs).toEqual(['scheduled_job_watch']);
    expect(problems[0].message).toMatch(/ALREADY-APPLIED/);
  });

  it('a file production already holds under its own name (installed ahead) is not a collision', () => {
    const rows = parseInstalledRows(
      '20261219002107|im_back_on_a_lightning_anchor_with_no_pool_enters_the_pool'
    );
    expect(productionVersionCollisions([THE_FIX], rows)).toEqual([]);
    // ... or under the 55-character cut the installer also reads.
    const long = 'supabase/migrations/20261219010000_' + 'a'.repeat(60) + '.sql';
    expect(
      productionVersionCollisions([long], parseInstalledRows('20261219010000|' + 'a'.repeat(55)))
    ).toEqual([]);
  });

  it('a fresh version, and paths that are not migrations, are free', () => {
    expect(
      productionVersionCollisions(
        [
          'supabase/migrations/20261219015347_a_sitting_out_lightning_anchor_rejoins_the_pool_on_im_back.sql',
          'server/src/engine/ServerTableEngineBase.ts',
          'docs/20261219002107_notes.sql',
        ],
        PRODUCTION
      )
    ).toEqual([]);
  });

  it('the window rehearsal captures production names and runs the check before restoring', () => {
    const wf = readFileSync(
      resolve(ROOT, '.github/workflows/window-migrations-install-before-merge.yml'),
      'utf8'
    );
    expect(wf).toContain(
      "select version || '|' || coalesce(name, '') from supabase_migrations.schema_migrations order by 1"
    );
    expect(wf).toContain('${{ runner.temp }}/out/installed-rows.txt');
    const ordinary = wf.slice(wf.indexOf('\n  ordinary:'));
    const check = ordinary.indexOf('node scripts/ci/check-migration-version-free-in-production.mjs');
    expect(check).toBeGreaterThan(-1);
    expect(ordinary.slice(0, check)).toContain('INSTALLED_ROWS: ${{ runner.temp }}/in/installed-rows.txt');
    expect(check).toBeLessThan(ordinary.indexOf('restore-schema-for-rehearsal.sh'));
  });
});
