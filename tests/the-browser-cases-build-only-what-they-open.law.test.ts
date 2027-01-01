/**
 * LAW: a browser case waits for a build of the client only if it opens one,
 * and the cases are dealt to the machines by how long they take.
 *
 * Until 2026-12-25 every CSS Beat case ran on one of 20 machines, and each
 * machine first built the whole client (337 to 454 seconds on #14417). 24 of
 * the 33 specs never open it. The cases were cut into equal counts, so one
 * machine carried 811 seconds of them and another 55, and that one machine set
 * the finish time of every client pull request (20.7 minutes).
 *
 * Pinned here: the components job has no build and nothing to serve; a spec
 * that reads the built client is not in it; the deal gives every case to
 * exactly one machine and none to nobody; the weights only balance; and a
 * change to the deal runs the suite it deals.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
// @ts-expect-error ESM CI script tested through its public exports.
import {
  deal,
  withinTime,
  parseList,
  readWeights,
  weightKey,
} from '../scripts/ci/css-beat-shards.mjs';
// @ts-expect-error ESM CI script tested through its public exports.
import { classifyChangedPaths, cssBeatJobInputs } from '../scripts/ci/classify-ci-changes.mjs';

const ROOT = resolve(__dirname, '..');
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');
const ci = parse(read('.github/workflows/ci.yml'));
const built = ci.jobs['css-beats-e2e'];
const components = ci.jobs['css-beats-components'];
const beats = (job: any) => job.steps.find((step: any) => step.id === 'css-beats');
const specsOf = (job: any): string[] => beats(job).run.match(/tests\/e2e\/[\w./-]+\.spec\.ts/g);

/** What a spec says when it opens the built client: its address, a page of it, or its files. */
const OPENS_THE_CLIENT =
  /process\.env\.(?:ARENA_BASE_URL|BASE_URL)|\.goto\(\s*['"`](?:\.?\/|[a-z-]+\/)|resolve\(\s*['"`]dist\//;

describe('only a case that opens the built client waits for one', () => {
  it('the components job builds nothing, downloads nothing and serves nothing', () => {
    expect(components.needs).toBe('changes');
    for (const step of components.steps) {
      expect(step.run ?? '', step.name).not.toMatch(/npm run build|vite (?:build|preview)/);
      expect(step.uses ?? '', step.name).not.toContain('download-artifact');
    }
  });

  it('a spec that opens the built client is in the job that has one, and the others are not', () => {
    const open = (spec: string) => OPENS_THE_CLIENT.test(read(spec));
    expect(specsOf(components).filter(open)).toEqual([]);
    expect(specsOf(built).filter((spec) => !open(spec))).toEqual([]);
  });

  it('a spec put in the wrong job fails instead of testing the deployed site', () => {
    // Those specs fall back to https://smarter.poker when no address is given.
    for (const name of ['ARENA_BASE_URL', 'BASE_URL'])
      expect(beats(components).env[name]).toMatch(/^http:\/\/127\.0\.0\.1:9\//);
  });

  it('every spec of both jobs admits the browser suite when it changes', () => {
    const input = cssBeatJobInputs(ROOT);
    for (const spec of [...specsOf(built), ...specsOf(components)])
      expect(input(spec), spec).toBe(true);
  });
});

// Every machine a step names: `matrix.shard == 5`, or `matrix.shard >= 2 && matrix.shard <= 4`.
const machinesOf = (condition: string): number[] => {
  const one = /^matrix\.shard == (\d+)$/.exec(condition);
  const many = /^matrix\.shard >= (\d+) && matrix\.shard <= (\d+)$/.exec(condition);
  if (one) return [Number(one[1])];
  if (!many) return [];
  return Array.from({ length: Number(many[2]) - Number(many[1]) + 1 }, (_, i) => +many[1] + i);
};

describe('the phone table is cut into parts and loses nothing', () => {
  it('one machine runs the dealer button cases and three run exactly the rest', () => {
    const cut = built.steps.filter((step: any) =>
      String(step.run ?? '').includes('tests/live-turn/phone-table-layout.pw.ts')
    );
    expect(cut).toHaveLength(2);
    const [rest, dealer] = cut;
    expect(rest.if).not.toBe(dealer.if);
    expect(machinesOf(dealer.if)).toHaveLength(1);
    const thirds = machinesOf(rest.if);
    expect(built.strategy.matrix.shard).toEqual(
      expect.arrayContaining([...thirds, ...machinesOf(dealer.if)])
    );
    // Parts 1/3, 2/3 and 3/3: as many machines as parts, counted from the first.
    expect(rest.env.MACHINE).toBe('${{ matrix.shard }}');
    const parts = ` --fully-parallel --shard=$((MACHINE - ${thirds[0] - 1}))/${thirds.length}`;
    expect(thirds).toHaveLength(3);
    const phrase = /^(.*) --grep "([^"]+)"$/.exec(dealer.run)!;
    expect(rest.run).toBe(`${phrase[1]} --grep-invert "${phrase[2]}"${parts}`);
    expect(read('tests/live-turn/phone-table-layout.pw.ts')).toContain(phrase[2]);
  });

  it('every machine of the job has work, and every step names a machine that exists', () => {
    const named = built.steps.flatMap((step: any) => machinesOf(step.if ?? ''));
    expect([...new Set<number>(named)].sort()).toEqual(built.strategy.matrix.shard);
  });
});

describe('a browser job does not write the evidence archives to disk', () => {
  const FOLDERS = ['docs/evidence', 'server/release-evidence', 'art-source'];
  const BROWSER = [
    'build',
    'css-beats-build',
    'css-beats-e2e',
    'css-beats-components',
    'diamond-playfield-e2e',
  ];

  it('and no other job leaves anything of them out, because the others may read them', () => {
    const without = Object.entries<any>(ci.jobs)
      .filter(([, job]) =>
        (job.steps ?? []).some((step: any) =>
          String(step.with?.['sparse-checkout'] ?? '').includes('!/')
        )
      )
      .map(([name]) => name);
    expect(without.sort()).toEqual([...BROWSER].sort());
    for (const name of BROWSER) {
      const checkout = ci.jobs[name].steps.find((step: any) =>
        String(step.uses ?? '').startsWith('actions/checkout@')
      );
      expect(checkout.with['sparse-checkout'].trim().split('\n'), name).toEqual([
        '/*',
        ...FOLDERS.map((folder) => `!/${folder}/`),
      ]);
    }
  });

  it('nothing a browser job runs names one of them', () => {
    const scripts = JSON.parse(read('package.json')).scripts as Record<string, string>;
    const commands = [
      ...BROWSER.flatMap((name) => ci.jobs[name].steps.map((step: any) => step.run ?? '')),
      ...Object.entries(scripts)
        .filter(([name]) => /^(?:build|test:(?:e2e|performance|a11y)|check:stats)/.test(name))
        .map(([, command]) => command),
    ].join('\n');
    const files = new Set(
      commands.match(/(?:scripts|tests)\/[\w./-]+\.(?:mjs|sh|ts)/g)!.filter((file) => {
        try {
          return Boolean(read(file));
        } catch {
          return false;
        }
      })
    );
    expect(files.size).toBeGreaterThan(40);
    const walk = (dir: string): string[] =>
      readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((entry) =>
        entry.isDirectory() ? walk(`${dir}/${entry.name}`) : [`${dir}/${entry.name}`]
      );
    for (const dir of ['tests/e2e', 'tests/live-turn', 'tests/push-browser'])
      for (const file of walk(dir)) if (/\.(?:ts|tsx|mjs)$/.test(file)) files.add(file);
    const readers = [...files].filter((file) => {
      const source = read(file);
      return FOLDERS.some((folder) => source.includes(folder));
    });
    expect(readers).toEqual([]);
  });
});

describe('the deal', () => {
  const weights = {
    default: 1,
    cases: {
      'webkit slow.spec.ts': { seconds: 24, workers: 2 },
      'chromium mid.spec.ts': { seconds: 6 },
    },
  };
  const line = (project: string, file: string, i: number) =>
    `[${project}] › ${file}:${i}:3 › group › case ${i}`;
  const cases = [
    ...Array.from({ length: 30 }, (_, i) => line('webkit', 'slow.spec.ts', i + 1)),
    ...Array.from({ length: 50 }, (_, i) => line('chromium', 'mid.spec.ts', i + 1)),
    ...Array.from({ length: 400 }, (_, i) => line('chromium', 'new.spec.ts', i + 1)),
  ];

  it('gives every case to exactly one machine, the same on every machine', () => {
    for (const total of [1, 2, 3, 8, 12]) {
      const machines = deal(cases, total, weights);
      expect(machines).toHaveLength(total);
      expect(machines.flatMap((m: any) => m.cases).sort()).toEqual([...cases].sort());
      for (const machine of machines) expect(machine.cases.length).toBeGreaterThan(0);
      expect(deal(cases, total, weights)).toEqual(machines);
    }
  });

  it('keeps all cases in order on one machine and respects the lowest worker limit', () => {
    expect(deal(cases, 1, weights)).toEqual([{ workers: 2, seconds: 1420, cases }]);
    expect(deal(cases.slice(30), 1, weights)[0].workers).toBeNull();
    expect(() => deal([], 1, weights)).toThrow(/Cannot deal/);
    expect(() => deal(cases, 0, weights)).toThrow(/Cannot deal/);
  });

  it('opens about four minutes for a simple change: its own cases, then some of every file', () => {
    const chosen = withinTime(cases, ['tests/e2e/mid.spec.ts'], weights, 400);
    expect(chosen.filter((line: string) => line.includes('mid.spec.ts'))).toHaveLength(50);
    expect(chosen.some((line: string) => line.includes('slow.spec.ts'))).toBe(true);
    expect(chosen.some((line: string) => line.includes('new.spec.ts'))).toBe(true);
    expect(deal(chosen, 1, weights)[0].seconds).toBeLessThan(500);
    expect(withinTime(cases.slice(30, 40), [], weights, 400)).toHaveLength(10);
  });

  it('ends all machines close together, where equal counts did not', () => {
    const seconds = deal(cases, 8, weights).map((m: any) => m.seconds);
    const mean = (30 * 24 + 50 * 6 + 400) / 8;
    expect(Math.max(...seconds)).toBeLessThan(mean * 1.25);
    // Equal counts put all thirty slow cases on one machine.
    expect(30 * 24).toBeGreaterThan(mean * 3);
  });

  it('runs the heavy cases two at a time and nothing else that way', () => {
    for (const machine of deal(cases, 8, weights)) {
      const slow = machine.cases.some((c: string) => weightKey(c) === 'webkit slow.spec.ts');
      expect(machine.workers).toBe(slow ? 2 : null);
      if (slow) for (const c of machine.cases) expect(weightKey(c)).toBe('webkit slow.spec.ts');
    }
  });

  it('still deals everything when no case has a weight, or all are heavy', () => {
    for (const w of [
      { default: 1, cases: {} },
      { default: 1, cases: { 'webkit slow.spec.ts': { seconds: 9, workers: 2 } } },
    ]) {
      const some = cases.slice(0, 30);
      expect(
        deal(some, 8, w)
          .flatMap((m: any) => m.cases)
          .sort()
      ).toEqual([...some].sort());
    }
  });

  it('refuses to give a machine nothing, and a list it cannot read', () => {
    expect(() => deal(cases.slice(0, 5), 8, weights)).toThrow(/Cannot deal 5 cases/);
    const listed = `Listing tests:\n  ${cases[0]}\n  ${cases[1]}\nTotal: 2 tests in 1 file\n`;
    expect(parseList(listed)).toEqual(cases.slice(0, 2));
    expect(() => parseList(listed.replace('2 tests', '3 tests'))).toThrow(/cleanly/);
    expect(() => parseList(listed.replace(cases[1], cases[0]))).toThrow(/cleanly/);
    expect(() => parseList('')).toThrow(/cleanly/);
  });

  it('checks what Playwright selected against what was dealt before it runs', () => {
    const source = read('scripts/ci/css-beat-shards.mjs');
    const check = source.indexOf('cases of the ${mine.cases.length} dealt');
    expect(check).toBeGreaterThan(-1);
    expect(source.indexOf("stdio: 'inherit'")).toBeGreaterThan(check);
  });

  // Run 51853232702: groups without a mark ran four at a time, and three WebKit cases
  // that press every amount on a whole table ran out of their 30 seconds. They had run
  // two at a time until then, through a shard number in ci.yml.
  it('keeps every group that ran two at a time running two at a time, however quick it is', () => {
    const { cases: weighed } = readWeights();
    for (const key of [
      'webkit-footer css/a-click-reaches-every-chip-amount.spec.ts',
      'webkit-footer support/thePostItSeat/sceneCases.ts',
      'webkit-footer css/moneyPopupCases.ts',
      'webkit-footer support/compactLobbyRowsCases.ts',
      'webkit-footer support/gameLobbyCardCases.ts',
      'webkit-footer support/initialTableReadinessCases.ts',
      'webkit-footer support/mobileAvatarPaintCases.ts',
      'chromium support/observerAvatarSizingCases.ts',
      'chromium table-proportions.spec.ts',
    ])
      expect(weighed[key]?.workers, key).toBe(2);
    const fresh = [
      ...Array.from({ length: 9 }, (_, i) => line('webkit-footer', 'fresh.spec.ts', i + 1)),
      ...Array.from({ length: 9 }, (_, i) => line('chromium', 'fresh.spec.ts', i + 1)),
    ];
    for (const machine of deal(fresh, 4, weights))
      expect(machine.workers).toBe(machine.cases[0].startsWith('[webkit') ? 2 : null);
  });

  it('names real files in the weights, and a change to the deal runs the suite', () => {
    const { cases: weighed } = readWeights();
    expect(Object.keys(weighed).length).toBeGreaterThan(20);
    for (const [key, weight] of Object.entries<any>(weighed)) {
      expect(() => read(`tests/e2e/${key.split(' ')[1]}`), key).not.toThrow();
      expect(weight.seconds, key).toBeGreaterThan(0);
    }
    for (const path of ['scripts/ci/css-beat-shards.mjs', 'scripts/ci/css-beat-weights.json'])
      expect(classifyChangedPaths([path]), path).toMatchObject({
        src: true,
        tests: true,
        server: false,
      });
  });
});
