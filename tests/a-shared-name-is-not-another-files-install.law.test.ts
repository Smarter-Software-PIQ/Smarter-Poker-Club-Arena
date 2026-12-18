/**
 * LAW: A ROW RECORDED FOR ANOTHER COMMITTED FILE IS NOT THIS FILE'S INSTALL
 * (2026-12-17).
 *
 * scripts/new-migration.mjs cuts a slug to 60 characters, so
 * 20261217162721_horse_option_register_holdem_tournament_opener_facing_rerais.sql
 * (PR #13561) carried the same name as 20261214041555 (PR #13391). The
 * applier's ALREADY-APPLIED check matched the Dec 14 row by NAME, so the Dec 17
 * file never ran; the Backup selector, which counts versions, kept calling it
 * uninstalled, no engine release could be certified, and the 7 PM Chicago
 * cutover shipped nothing.
 *
 * Pinned here:
 *   1. one rule (scripts/ci/recorded-as-this-file.mjs): a row is this file's
 *      when it carries this file's version, or when its name matches and its
 *      version is NOT another committed file's;
 *   2. every installer path uses it: older-first, the newer drain, the
 *      applier itself, the queue's already-applied check, the window
 *      installer, both door checks and the liveness check;
 *   3. a superseded twin (20261118025205 -> 20261118030451) still never
 *      installs;
 *   4. scripts/new-migration.mjs refuses a name that matches an existing
 *      file's name in its first 55 characters;
 *   5. the tree holds no live pair (2026-12-17, 22:15 CST): the applier's
 *      database claim (smarter_private.fn_ca_migration_applier_claim_admit)
 *      refuses any file whose name, or its first 55 characters, is already
 *      recorded, whatever the version. Run 50222763073 refused the Dec 17
 *      file that way, so it is SUPERSEDED BY 20261218041830, the same single
 *      register call under a distinct name. From the order floor on, every
 *      group of files sharing a 55-character name keeps at most one file that
 *      is not superseded, so no installable file waits on a name.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  committedVersions,
  isHeld,
  rowIsThisFile,
  rowsForFile,
} from '../scripts/ci/recorded-as-this-file.mjs';
import {
  pendingNewerDrainFiles,
  pendingOlderFiles,
} from '../scripts/ci/install-older-merged-first.mjs';
import { isRecorded } from '../scripts/ci/window-migration-doors.mjs';
import { matchedByName, supersededBy } from '../scripts/ci/check-migrations-are-live.mjs';

const ROOT = resolve(__dirname, '..');
const read = (p: string) => readFileSync(resolve(ROOT, p), 'utf8');

const NAME = 'horse_option_register_holdem_tournament_opener_facing_rerais';
const DEC14 = `20261214041555_${NAME}.sql`;
const DEC17 = `20261217162721_${NAME}.sql`;
const DEC14_ROW = { version: '20261214041555', name: NAME };
const FILES = [DEC14, DEC17];
const COMMITTED = committedVersions(FILES);

describe('a row recorded for another committed file is not this file', () => {
  it('reads the Dec 17 incident as not installed, the Dec 14 file as installed', () => {
    expect(rowIsThisFile(DEC14, DEC14_ROW, COMMITTED)).toBe(true);
    expect(rowIsThisFile(DEC17, DEC14_ROW, COMMITTED)).toBe(false);
    expect(isHeld(DEC17, [DEC14_ROW], COMMITTED)).toBe(false);
    expect(rowsForFile(DEC17, [DEC14_ROW], COMMITTED)).toEqual([]);
  });

  it('keeps the apply-time stamp a name match exists for', () => {
    const stamped = { version: '20261120093000', name: 'an_apply_time_stamp' };
    const file = '20261120090000_an_apply_time_stamp.sql';
    expect(isHeld(file, [stamped], committedVersions([file]))).toBe(true);
  });

  it('keeps the 55-character truncated name', () => {
    const slug = 'a'.repeat(58);
    const file = `20261120090000_${slug}.sql`;
    const row = { version: '20261120093000', name: slug.slice(0, 55) };
    expect(isHeld(file, [row], committedVersions([file]))).toBe(true);
  });

  it('counts its own version whatever the name says', () => {
    expect(isHeld(DEC17, [{ version: '20261217162721', name: 'other' }], COMMITTED)).toBe(true);
  });
});

describe('every installer path uses the rule', () => {
  it('older-first installs the Dec 17 file', () => {
    const plan = pendingOlderFiles({
      target: '20261217200000_later.sql',
      files: [...FILES, '20261217200000_later.sql'],
      readSql: () => 'BEGIN; COMMIT;',
      installed: [DEC14_ROW],
    });
    expect(plan.install).toEqual([DEC17]);
  });

  it('the newer drain installs the Dec 17 file', () => {
    const plan = pendingNewerDrainFiles({
      target: '20261217000000_earlier.sql',
      files: ['20261217000000_earlier.sql', ...FILES],
      readSql: () => 'BEGIN; COMMIT;',
      installed: [DEC14_ROW, { version: '20261217000000', name: 'earlier' }],
      override: 'law',
    });
    expect(plan.install).toEqual([DEC17]);
  });

  it('a superseded twin still never installs', () => {
    const twin = '20261118025205_madness_plo5_vpip_floor_is_forty.sql';
    const kept = '20261118030451_madness_plo5_vpip_floor_is_forty.sql';
    const plan = pendingOlderFiles({
      target: '20261120000000_later.sql',
      files: [twin, kept, '20261120000000_later.sql'],
      readSql: (f: string) =>
        f === twin ? '-- SUPERSEDED BY 20261118030451\nBEGIN; COMMIT;' : 'BEGIN; COMMIT;',
      installed: [{ version: '20261118030451', name: 'madness_plo5_vpip_floor_is_forty' }],
    });
    expect(plan.install).toEqual([]);
    expect(plan.superseded).toEqual([twin]);
  });

  it('the window and door checks read it when given the committed versions', () => {
    expect(isRecorded(DEC17, [DEC14_ROW])).toBe(true); // unchanged without them
    expect(isRecorded(DEC17, [DEC14_ROW], COMMITTED)).toBe(false);
  });

  it('the liveness check reads it when given the owners', () => {
    const recorded = new Set([NAME]);
    const prefixes = new Set([NAME.slice(0, 55)]);
    const owners = {
      byName: new Map([[NAME, new Set(['20261214041555'])]]),
      byPrefix: new Map([[NAME.slice(0, 55), new Set(['20261214041555'])]]),
      committed: COMMITTED,
    };
    expect(matchedByName(DEC14, recorded, prefixes, owners)).toBe(true);
    expect(matchedByName(DEC17, recorded, prefixes, owners)).toBe(false);
  });

  it('the applier, the queue check and every caller are wired to it', () => {
    expect(read('scripts/ci/apply-recorded-migration.mjs')).toMatch(
      /already = rowsForFile\(file, rows, committedVersions\(readdirSync\(DIR\)\)\)/
    );
    const queue = read('.github/workflows/apply-merged-migration.yml');
    expect(queue).toMatch(
      /String\(r\.version\) === version \|\| \(committed !== null && !committed\.has\(String\(r\.version\)\)\)/
    );
    expect(queue).not.toMatch(/OR name = left\(\$2, 55\) LIMIT 1/);
    expect(read('scripts/ci/install-window-migrations.mjs')).toMatch(
      /!isHeld\(f, recorded, committed\)/
    );
    expect(read('scripts/ci/window-migration-doors.mjs')).toMatch(
      /isRecorded\(file, recorded, committed\)/
    );
    expect(read('scripts/ci/check-pr-engine-doors.mjs')).toMatch(/committed: committedVersions\(/);
    expect(read('scripts/ci/check-migrations-are-live.mjs')).toMatch(
      /matchedByName\(file, recorded, recordedPrefixes, owners\)/
    );
  });
});

describe('a new migration cannot take an existing name', () => {
  it('new-migration.mjs refuses a 55-character name collision', () => {
    const src = read('scripts/new-migration.mjs');
    expect(src).toMatch(/names\.has\(slug\.slice\(0, 55\)\)/);
    expect(src).toMatch(/process\.exit\(1\)/);
  });
});

describe('the tree holds no installable pair under one name', () => {
  const DIR = resolve(ROOT, 'supabase/migrations');
  const all = readdirSync(DIR).filter((f) => /^\d{14}_[a-z0-9_]+\.sql$/.test(f));
  const FLOOR = '20261110000000';

  it('the Dec 17 file is superseded by its distinct-name successor', () => {
    const successor = all.find((f) => f.startsWith('20261218041830_'));
    expect(successor).toBe(
      '20261218041830_horse_option_register_opener_reraise_priced_on_every_answer.sql'
    );
    const dec17 = read(`supabase/migrations/${DEC17}`);
    expect(supersededBy(dec17, all)).toBe('20261218041830');
    const call =
      "fn_ca_horse_option_register('holdemTournamentOpenerFacingReraiseIsPricedOnEveryAnswer', 'plain', false, 'shadow', ";
    expect(dec17).toContain(call);
    expect(read(`supabase/migrations/${successor}`)).toContain(call);
  });

  it('from the order floor on, a shared 55-character name keeps at most one installable file', () => {
    const groups = new Map<string, string[]>();
    for (const f of all) {
      const [, version, slug] = /^(\d{14})_([a-z0-9_]+)\.sql$/.exec(f)!;
      if (version < FLOOR) continue;
      const key = slug.slice(0, 55);
      groups.set(key, [...(groups.get(key) ?? []), f]);
    }
    const live = [...groups.values()]
      .filter((g) => g.length > 1)
      .map((g) => g.filter((f) => !supersededBy(read(`supabase/migrations/${f}`), all)))
      .filter((g) => g.length > 1);
    expect(live).toEqual([]);
  });
});
