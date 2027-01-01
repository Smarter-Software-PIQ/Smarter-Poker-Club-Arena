/**
 * LAW - A FILE FIVE REPOSITORIES SHARE SAYS SO ON ITS PULL REQUEST (2026-12-31).
 *
 * On 2026-12-30 #15246 changed one of five byte-identical copies and merged; the estate audit
 * found it afterwards. The pull request itself is now asked, early and in the required job, and
 * five pull requests that carry the same bytes can land in any order.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
// @ts-expect-error -- a plain script, without types
import * as match from '../scripts/ci/shared-files-match.mjs';

const ROOT = resolve(__dirname, '..');
const read = (file: string) => readFileSync(join(ROOT, file), 'utf8');
const lists = match.estateLists(read('.github/scripts/estate-integrity.sh'));
const HOME = 'Smarter-Poker-Club-Arena';
const FILE = 'scripts/agent-workspace.sh';
const siblings: string[] = lists.repos.filter((repo: string) => repo !== HOME);

type Pull = { number: number; sha: string; blob: string };
/** Five repositories: what main holds, and which pull requests are open. */
function estate(old = 'old') {
  const main = new Map<string, string>(lists.repos.map((repo: string) => [repo, old]));
  const pulls = new Map<string, Pull[]>(lists.repos.map((repo: string) => [repo, []]));
  const asked: string[] = [];
  const github = {
    blob: async (repo: string, path: string, ref: string | null) => {
      asked.push(`${repo}:${path}@${ref ?? 'main'}`);
      return ref ? pulls.get(repo)!.find((pull) => pull.sha === ref)!.blob : main.get(repo)!;
    },
    openPulls: async (repo: string) => pulls.get(repo)!,
  };
  const ask = async (home: string, blob = 'new', changed = [FILE]) =>
    (
      await match.sharedFilesMatch({ changed, home, lists, blobHere: () => blob, github })
    ).behind.map((want: { repo: string }) => want.repo);
  return { main, pulls, ask, asked, github };
}

describe('a shared file changes in every repository', () => {
  it("reads the audit's own lists, as bash does", () => {
    const bash = (name: string) =>
      execFileSync(
        'bash',
        [
          '-c',
          `eval "$(sed -n '/^${name}=($/,/^)/p' .github/scripts/estate-integrity.sh)"; printf '%s\\n' "\${${name}[@]}"`,
        ],
        { cwd: ROOT, encoding: 'utf8' }
      )
        .trim()
        .split('\n');
    expect(lists.repos).toEqual(bash('REPOS'));
    expect(lists.files).toEqual(bash('SHARED_FILES'));
    expect(lists.own.size).toBe(bash('DELIBERATE_VARIANTS').length);
    expect(() => match.estateLists('REPOS=(\n)\n')).toThrow();
  });

  it('names every repository that is behind, and the next step', async () => {
    const world = estate();
    expect(await world.ask(HOME)).toEqual(siblings);
    const text = match.report(
      { behind: siblings.map((repo) => ({ repo, path: FILE, there: FILE })) },
      HOME
    );
    for (const repo of siblings) expect(text).toContain(repo);
    expect(text).toContain('node scripts/ops/open-shared-file-prs.mjs --open');
  });

  it('five pull requests can merge in any order, and none is ever stuck', async () => {
    for (let first = 0; first < lists.repos.length; first += 1) {
      const world = estate();
      lists.repos.forEach((repo: string, i: number) =>
        world.pulls.set(repo, [
          { number: 90, sha: 'other', blob: 'something else' },
          { number: i, sha: `head-${i}`, blob: 'new' },
        ])
      );
      const order = [...lists.repos.slice(first), ...lists.repos.slice(0, first)];
      for (const repo of order) {
        expect(await world.ask(repo), `${repo}, from ${order[0]}`).toEqual([]);
        world.main.set(repo, 'new');
        world.pulls.set(repo, []);
      }
    }
  });

  it('an open pull request with other bytes is not an answer', async () => {
    const world = estate();
    world.pulls.set(siblings[0], [{ number: 1, sha: 'x', blob: 'nearly' }]);
    expect(await world.ask(HOME)).toEqual(siblings);
  });

  it('a change that touches no shared file asks GitHub nothing', async () => {
    const world = estate();
    expect(await world.ask(HOME, 'new', ['src/App.tsx', 'docs/x.md'])).toEqual([]);
    expect(world.asked).toEqual([]);
  });

  it('a copy that differs on purpose is left alone, and its stored copy is held to it', async () => {
    const world = estate();
    expect(await world.ask(HOME, 'new', ['AGENT-PLAYBOOK.md'])).toEqual([]);
    expect(await world.ask('commander-shared', 'new', ['.husky/reference-transaction'])).toEqual([
      'smarter-poker-commander',
      'smarter-poker-workers',
    ]);
    const stored = '.github/estate-variants/Smarter-Poker-World-Hub/.husky/reference-transaction';
    expect(await world.ask(HOME, 'new', [stored])).toEqual(['Smarter-Poker-World-Hub']);
    world.main.set('Smarter-Poker-World-Hub', 'new');
    expect(await world.ask(HOME, 'new', [stored])).toEqual([]);
  });

  it('an unread repository is "could not tell", never a match', async () => {
    const world = estate();
    world.github.blob = async () => {
      throw new Error('HTTP 502');
    };
    await expect(world.ask(HOME)).rejects.toThrow('502');
    expect(read('scripts/ci/shared-files-match.mjs')).toMatch(
      /UNKNOWN: shared-files-match[^]*return 2;/
    );
  });

  it('is asked early and in the required job, on every pull request', () => {
    const workflow = (file: string) => parse(read(`.github/workflows/${file}`));
    const script = 'check-sensitive-paths-reviewed.mjs';
    expect(read(`scripts/ci/${script}`)).toContain('await checkSharedFiles(files)');
    const early = workflow('ownership-map.yml').jobs.ownership.steps;
    expect(early.at(-1).run).toContain(script);
    expect(early[0].with['sparse-checkout'].split('\n')).toContain('.github/scripts');
    const required = workflow('ci.yml').jobs.typecheck_compile.steps.at(-1);
    expect(required.run).toContain(script);
    expect(required['continue-on-error']).toBeUndefined();
  });
});
