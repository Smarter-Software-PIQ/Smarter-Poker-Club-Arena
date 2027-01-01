#!/usr/bin/env node
/**
 * THE RULES THAT READ A FOLDER (2026-12-26).
 *
 * A rule that lists a folder never names the file a change adds to it, so a search for the file's
 * name misses it. folderRules() finds the client tests that list a folder holding a changed file,
 * read from the tests themselves, those that refused somebody lately first, inside a time limit.
 * ui-test-selection.mjs runs them for a simple change (change-tier.mjs). Until 2026-12-27 they ran
 * before a push.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { readRefusals, secondsOf } from './client-test-seconds.mjs';

/** Worker-seconds of folder rules when the caller names no limit. */
export const FOLDER_RULE_SECONDS = 60;

const LISTS_A_FOLDER = /readdirSync\(|\breaddir\(|globSync\(|ls-files/;

/** The folders of this repository that a test names: 'a/b', or join(ROOT, 'a', 'b'). */
export function foldersNamed(root, source) {
  const folders = new Set();
  const strings = /(?:['"`][\w./@-]+['"`]\s*,?\s*)+/g;
  for (const [run] of source.replace(/^import .*$/gm, '').matchAll(strings)) {
    const parts = [...run.matchAll(/['"`]([\w./@-]+)['"`]/g)].map((m) => m[1]);
    for (let i = 0; i < parts.length; i++)
      for (let j = i + 1; j <= Math.min(parts.length, i + 4); j++) {
        const path = parts
          .slice(i, j)
          .join('/')
          .split('/')
          .filter((part) => part && part !== '.' && part !== '..')
          .join('/');
        if (!path || path.startsWith('node_modules')) continue;
        try {
          if (statSync(join(root, path)).isDirectory()) folders.add(path);
        } catch {
          // Not a folder of this repository.
        }
      }
  }
  return folders;
}

/** `{ run, left }`: client tests that list a folder holding a changed file. */
export function folderRules(
  root,
  changed,
  { limit = FOLDER_RULE_SECONDS, refusals = readRefusals() } = {}
) {
  const walk = (dir) =>
    readdirSync(join(root, dir), { withFileTypes: true }).flatMap((entry) =>
      entry.isDirectory()
        ? entry.name === '_archive' || entry.name === 'fixtures'
          ? []
          : walk(`${dir}/${entry.name}`)
        : [`${dir}/${entry.name}`]
    );
  const due = walk('tests')
    .filter((path) => /\.test\.tsx?$/.test(path) && !/\.pg\.test\./.test(path))
    .filter((path) => {
      const source = readFileSync(join(root, path), 'utf8');
      if (!LISTS_A_FOLDER.test(source)) return false;
      const folders = foldersNamed(root, source);
      // `git ls-files` with no folder named reads the whole repository.
      if (!folders.size) return source.includes('ls-files');
      return changed.some((file) => [...folders].some((dir) => file.startsWith(`${dir}/`)));
    })
    .sort(
      (a, b) =>
        (refusals[b] ?? 0) - (refusals[a] ?? 0) || secondsOf(a) - secondsOf(b) || (a < b ? -1 : 1)
    );
  const run = [];
  let spent = 0;
  for (const path of due) {
    if (spent + secondsOf(path) > limit) continue;
    spent += secondsOf(path);
    run.push(path);
  }
  return { run, left: due.length - run.length };
}
