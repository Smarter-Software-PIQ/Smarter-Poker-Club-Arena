import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * docs/ops/standalone-clubs.md says what broke in clubs outside a union and which test stops each one. On
 * 2027-01-01 it named a test that was not there under that name. A guard nobody can find is not one.
 */
const record = readFileSync('docs/ops/standalone-clubs.md', 'utf8');
const files = new Set(
  execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8', maxBuffer: 1 << 28 })
    .split('\0')
    .map((file) => file.slice(file.lastIndexOf('/') + 1))
);
/** Kept in the World Hub repository, which its own checks run. */
const WORLD_HUB = new Set(['messenger-chips-in-every-club.test.mjs', 'messenger-dock.test.mjs']);
const named = [
  ...new Set(
    [...record.matchAll(/`([\w.-]+\.(?:test\.(?:tsx?|mjs)|py|yml))`/g)].map(([, name]) => name)
  ),
];

describe('the standalone club record', () => {
  it('names only guards that exist', () => {
    expect(named.length).toBeGreaterThan(40);
    expect(named.filter((name) => !files.has(name) && !WORLD_HUB.has(name))).toEqual([]);
  });

  it('says what stops every fault it lists', () => {
    const rows = record
      .slice(record.indexOf('| What the club saw'), record.indexOf('## Rules That Follow'))
      .split('\n')
      .filter((line) => line.startsWith('|'))
      .slice(2)
      .map((line) => line.split('|').map((cell) => cell.trim()));
    expect(rows.length).toBeGreaterThan(40);
    expect(rows.filter((cells) => cells.slice(1, 4).some((cell) => !cell))).toEqual([]);
  });
});
