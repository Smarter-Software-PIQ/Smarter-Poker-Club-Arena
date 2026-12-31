/**
 * LAW: NO TWO TRACKED PATHS ARE EQUAL WHEN LOWERCASED (2026-12-31).
 *
 * A Mac disk keeps `Horseany.json` and `horseany.json` as one file. #15493 tracked two such pairs,
 * so every Mac checkout that held main showed two edits nobody had made, scripts/agent-push.sh
 * refused every push from it, and a check that lists the folder read one file of each pair.
 */
import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

/** Every group of paths that one Mac file would have to hold. */
function clashes(paths: string[]): string[][] {
  const groups = new Map<string, string[]>();
  for (const path of paths) {
    const key = path.normalize('NFC').toLowerCase();
    groups.set(key, [...(groups.get(key) ?? []), path]);
  }
  return [...groups.values()].filter((group) => group.length > 1);
}

describe('no two tracked paths are equal when lowercased', () => {
  it('finds a pair, in the file name or in a folder, and nothing else', () => {
    expect(clashes(['a/Horse.json', 'a/horse.json', 'b/horse.json'])).toEqual([
      ['a/Horse.json', 'a/horse.json'],
    ]);
    expect(clashes(['Docs/x.md', 'docs/x.md'])).toHaveLength(1);
    expect(clashes(['a/Horse.json', 'a/lowercase-horse.json'])).toEqual([]);
  });

  it('this repository has none', () => {
    // The index, not the disk: on a Mac the disk has already lost one of the two.
    const tracked = execFileSync('git', ['ls-files', '-z'], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    })
      .split('\0')
      .filter(Boolean);
    expect(tracked.length).toBeGreaterThan(1000);
    expect(clashes(tracked), 'Rename one of each pair: a Mac keeps them as one file').toEqual([]);
  });
});
