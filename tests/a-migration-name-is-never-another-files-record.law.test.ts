import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ledgerIndex, loadHonoured } from '../scripts/ci/migration-ledger-match.mjs';
import { SAME_NAME_MIGRATION_FILES } from '../scripts/ci/same-name-migration-files.mjs';

/**
 * 2026-12-17, MergedMigrationNotInstalled for 20261217162721. Two different
 * Horse option register migrations carried one 60-character name. The first
 * installed on December 14; every installer and gate matched the ledger by
 * name as well as by version, so the second read as ALREADY-APPLIED on every
 * dispatch (run 50171827859 ended green naming version 20261214041555) and
 * could never install. docs/changelog/2026-12-17-a-migration-name-is-never-another-files-record.md
 */
const ROOT = resolve(__dirname, '..');
const DIR = join(ROOT, 'supabase', 'migrations');
const FILE = /^(\d{14})_([a-z0-9_]+)\.sql$/;
const files = readdirSync(DIR).filter((f) => FILE.test(f));
const registry = SAME_NAME_MIGRATION_FILES as unknown as {
  honoured: { file: string; recordedAs: string }[];
  existing: Record<string, string[]>;
};
const NAME = 'horse_option_register_holdem_tournament_opener_facing_rerais';
const FIRST = `20261214041555_${NAME}.sql`;
const SECOND = `20261217162721_${NAME}.sql`;

describe("a migration name is never another file's record", () => {
  it('no new migration takes a name (first 55 characters) another file has', () => {
    const groups = new Map<string, string[]>();
    for (const f of files) {
      const key = FILE.exec(f)![2].slice(0, 55);
      groups.set(key, [...(groups.get(key) || []), f]);
    }
    const offenders: string[] = [];
    for (const [key, members] of groups) {
      if (members.length < 2) continue;
      const frozen: string[] = registry.existing[key] || [];
      const extra = members.filter((f) => !frozen.includes(f));
      if (extra.length) offenders.push(`${key}: ${extra.join(', ')}`);
    }
    expect(
      offenders,
      'A new migration has the name of an existing one. The ledger is also read by\n' +
        'name, so the second file of a name was once never installed. Rename the new\n' +
        'file (node scripts/new-migration.mjs picks a free name); never add it to\n' +
        'scripts/ci/same-name-migration-files.mjs.\n' +
        offenders.join('\n')
    ).toEqual([]);
  });

  it('the frozen same-change list is never added to', () => {
    expect(registry.honoured).toHaveLength(30);
    expect(createHash('sha256').update(JSON.stringify(registry.honoured)).digest('hex')).toBe(
      '61bdbc97afd62dffc81ec914e5fd07f9d3fab4258044c30a211fcc47fb3f9a52'
    );
    expect(registry.honoured.map((r: { file: string }) => r.file)).not.toContain(SECOND);
  });

  it('a name row another file owns does not record this file', () => {
    const ledger = ledgerIndex([{ version: '20261214041555', name: NAME }], files);
    expect(ledger.isRecorded(FIRST)).toBe(true);
    expect(ledger.isRecorded(SECOND)).toBe(false);
    expect(ledger.foreignOnly(SECOND)).toBe(true);
    const after = ledgerIndex(
      [
        { version: '20261214041555', name: NAME },
        { version: '20261217162721', name: NAME },
      ],
      files
    );
    expect(after.rowsFor(SECOND).map((r: { version: string }) => r.version)).toEqual([
      '20261217162721',
    ]);
  });

  it('a name row no file owns still records the file (a direct apply stamps its own version)', () => {
    const ledger = ledgerIndex([{ version: '20261217999999', name: NAME.slice(0, 55) }], files);
    expect(ledger.isRecorded(SECOND)).toBe(true);
    expect(ledger.foreignOnly(SECOND)).toBe(false);
  });

  it('a frozen same-change pair still reads as recorded', () => {
    const honoured = loadHonoured();
    for (const [file, versions] of honoured) {
      const version = [...versions][0];
      const ledger = ledgerIndex([{ version, name: FILE.exec(file)![2] }], files, honoured);
      expect(ledger.isRecorded(file), file).toBe(true);
    }
  });

  it('an empty file listing is refused, never read as "nothing owns anything"', () => {
    expect(() => ledgerIndex([], [])).toThrow();
  });

  it('every reader of the ledger by name asks the shared rule', () => {
    const byName = /slice\(0, ?55\)|left\(\$\d, ?55\)|[^_]NAME_PREFIX\)/;
    const viaDoors = /from '\.\/window-migration-doors\.mjs'/;
    const offenders: string[] = [];
    for (const dir of ['scripts/ci', 'scripts/ops', '.github/workflows']) {
      for (const f of readdirSync(join(ROOT, dir))) {
        if (!/\.(mjs|yml|sh)$/.test(f) || /\.test\.mjs$/.test(f)) continue;
        if (f === 'migration-ledger-match.mjs') continue;
        const text = readFileSync(join(ROOT, dir, f), 'utf8');
        if (!byName.test(text) || !/schema_migrations/.test(text)) continue;
        if (!text.includes('migration-ledger-match') && !viaDoors.test(text))
          offenders.push(`${dir}/${f}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('both generators refuse or rename a taken name', () => {
    expect(readFileSync(join(ROOT, 'scripts/new-migration.mjs'), 'utf8')).toMatch(
      /takenNames\.has\(slug\.slice\(0, 55\)\)/
    );
    expect(readFileSync(join(ROOT, 'scripts/reserve-migration-version.sh'), 'utf8')).toMatch(
      /another migration already has this name/
    );
  });
});
