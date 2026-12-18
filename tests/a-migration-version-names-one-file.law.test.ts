/**
 * ONE MIGRATION VERSION, ONE FILE (2026-12-18).
 *
 * #13648 (Lightning switches on for a crowd) and #13649 (Home Games round
 * three) each hand-picked version 20261218041000. Each was green against the
 * main it was built on; both merged in the 4:15 AM window on 2026-12-18.
 * Supabase keys schema_migrations on the version, so production recorded the
 * Home Games file and the Lightning change never ran, and main's own version
 * uniqueness test went red for every pull request after them. The clash only
 * existed between two open pull requests, so no per-pull-request check could
 * see it. The required "Migration merge window" status sees every open pull
 * request at merge time: it now holds the second one, and any pull request
 * whose migration version or 55-character name main already has.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  addedMigrations,
  ghRunner,
  MERGE_WINDOW_OVERRIDE_LABEL,
  migrationIdentityHolds,
  publish,
} from '../scripts/ci/migration-merge-window.mjs';

const NOW = Date.parse('2026-12-18T10:20:00Z'); // 4:20 AM CST: the window is open
const LIGHTNING = 'supabase/migrations/20261218041000_lightning_switches_on_for_a_crowd_not_five.sql';
const HOME_GAMES = 'supabase/migrations/20261218041000_home_game_round3_schema.sql';
const add = (path: string, changeType = 'ADDED') => ({ path, changeType, sql: 'BEGIN;\nSELECT 1;\nCOMMIT;\n' });
const pr = (number: number, { isDraft = false, updatedAt = '2026-12-18T09:00:00Z', baseRefName = 'main', labels = [] as string[], body = '' } = {}) => ({
  number,
  isDraft,
  updatedAt,
  baseRefName,
  headRefOid: `${number}`.padStart(12, '0') + 'b'.repeat(28),
  body,
  labels: { nodes: labels.map((name) => ({ name })) },
  commits: { nodes: [{ commit: { status: { contexts: [] } } }] },
});
const holds = (prepared: { pr: ReturnType<typeof pr>; files: unknown[] }[], baseMigrations: string[] = []) =>
  migrationIdentityHolds(prepared, { nowMs: NOW, baseMigrations });

describe('one migration version names one file', () => {
  it('holds #13649, not #13648, when both add version 20261218041000 (the 2026-12-18 4:15 AM window)', () => {
    const h = holds([
      { pr: pr(13649), files: [add(HOME_GAMES)] },
      { pr: pr(13648), files: [add(LIGHTNING)] },
    ]);
    expect([...h.keys()]).toEqual([13649]);
    expect(h.get(13649)).toBe(
      'Migration version 20261218041000 is also used by #13648: reissue it with node scripts/new-migration.mjs'
    );
  });

  it('holds a pull request whose version main already has: main moved after its checks ran', () => {
    const h = holds([{ pr: pr(13650), files: [add(LIGHTNING)] }], [HOME_GAMES]);
    expect(h.get(13650)).toMatch(/^Migration version 20261218041000 is already 20261218041000_home_game_round3_schema\.sql on main: reissue/);
  });

  it('holds a name that agrees with another in its first 55 characters (the installer reads them as one)', () => {
    const name = 'a_long_migration_name_that_agrees_for_fifty_five_characters_';
    const h = holds(
      [
        { pr: pr(2), files: [add(`supabase/migrations/20261218100000_${name}one.sql`)] },
        { pr: pr(1), files: [add(`supabase/migrations/20261218090000_${name}two.sql`)] },
      ],
      [`supabase/migrations/20261201000000_${name}three.sql`]
    );
    expect(h.get(1)).toMatch(/name matches 20261201000000 on main in 55 characters/);
    expect(h.get(2)).toMatch(/name matches 20261201000000 on main in 55 characters/);
    const noMain = holds([
      { pr: pr(2), files: [add(`supabase/migrations/20261218100000_${name}one.sql`)] },
      { pr: pr(1), files: [add(`supabase/migrations/20261218090000_${name}two.sql`)] },
    ]);
    expect([...noMain.keys()]).toEqual([2]);
    expect(noMain.get(2)).toMatch(/name matches #1's 20261218090000 in 55 characters/);
  });

  it('the same file in a stack of pull requests is one migration, not a clash', () => {
    expect(holds([{ pr: pr(13369), files: [add(LIGHTNING)] }, { pr: pr(13360), files: [add(LIGHTNING)] }], [LIGHTNING]).size).toBe(0);
  });

  it('a draft, an inactive pull request or one into another branch never blocks a ready one', () => {
    for (const other of [pr(1, { isDraft: true }), pr(1, { updatedAt: '2026-11-01T00:00:00Z' }), pr(1, { baseRefName: 'lane' })]) {
      expect(holds([{ pr: pr(2), files: [add(HOME_GAMES)] }, { pr: other, files: [add(LIGHTNING)] }]).size).toBe(0);
    }
  });

  it('a modified or deleted migration is not an added one', () => {
    expect(addedMigrations([add(LIGHTNING, 'MODIFIED'), add(HOME_GAMES, 'DELETED'), add('src/x.ts')])).toEqual([]);
    expect(addedMigrations([add(LIGHTNING, 'RENAMED')]).map((m) => m.version)).toEqual(['20261218041000']);
  });

  it('publish writes the hold inside an open window and past an outage override', () => {
    const body = 'Outage override: production is down and this migration restores the cash tables';
    const prepared = [
      { pr: pr(13649, { labels: [MERGE_WINDOW_OVERRIDE_LABEL], body }), files: [add(HOME_GAMES)], error: null },
      { pr: pr(13648), files: [add(LIGHTNING)], error: null },
    ] as unknown[] & { baseMigrations?: string[] };
    prepared.baseMigrations = [];
    const posted: string[][] = [];
    const real = ghRunner.exec;
    ghRunner.exec = ((args: string[]) => {
      posted.push(args);
      return '{}';
    }) as typeof ghRunner.exec;
    try {
      const out = publish(prepared, { repo: 'o/r', now: () => NOW, cadence: 'three-hourly', log: () => {} });
      expect(out.map((r: { number: number; state: string }) => [r.number, r.state])).toEqual([
        [13649, 'failure'],
        [13648, 'success'],
      ]);
      expect(posted.find((a) => a.join(' ').includes('000000013649'))?.join(' ')).toContain('also used by #13648');
    } finally {
      ghRunner.exec = real;
    }
  });

  it('the guard runs inside the required status, every pass, for one pull request too', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync('scripts/ci/migration-merge-window.mjs', 'utf8');
    expect(src).toMatch(/const held = holdsAt\(nowMs\)\.get\(pr\.number\);\s+if \(held\) verdict = \{ state: 'failure'/);
    expect(src).toMatch(/prepared\.baseMigrations = readBaseMigrations\(repo\)/);
    expect(src).toMatch(/prepared\.peers = readPullRequests\(repo, null/);
  });

  // The reissue itself showed the second hole: git reads a migration moved to a
  // new version as a RENAME, and every check that listed "added" migrations
  // with --diff-filter=A or AM skipped it (the version collision check said
  // "0 new migration(s)" for 20261218102917). A rename to a new version is a
  // new migration to the installer, so each of those calls turns renames off.
  it('every added-migration listing in scripts/ci sees a migration renamed to a new version', () => {
    const offenders: string[] = [];
    for (const name of readdirSync('scripts/ci')) {
      if (!/\.(mjs|js|sh)$/.test(name)) continue;
      const lines = readFileSync(`scripts/ci/${name}`, 'utf8').split('\n');
      lines.forEach((line, i) => {
        const m = /--diff-filter=([A-Z]+)/.exec(line);
        if (!m || !m[1].includes('A') || m[1].includes('R')) return;
        if (!/^\s*(\*|\/\/)/.test(line) && !lines.slice(Math.max(0, i - 3), i + 1).join(' ').includes('--no-renames')) {
          offenders.push(`${name}:${i + 1}`);
        }
      });
    }
    expect(offenders).toEqual([]);
  });
});
