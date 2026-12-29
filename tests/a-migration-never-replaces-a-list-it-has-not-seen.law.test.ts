/**
 * A MIGRATION NEVER REPLACES A LIST IT HAS NOT SEEN (2026-12-23).
 *
 * #14046 (20261222185536) and #14120 (20261223065841) each redefined
 * fn_ca_horse_option_trial_refused with the whole list. Both were green; the
 * later one was written from the older list, dropped
 * horseHoldsOneMemoryOfAnOpponent, and main broke a law from 7:10 to 10:11 AM.
 * These replay that merge from the two real files.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import {
  ghRunner,
  MERGE_WINDOW_OVERRIDE_LABEL,
  prepare,
  publish,
  pushAction,
  lastAnsweredPush,
  pushBringsMigration,
} from '../scripts/ci/migration-merge-window.mjs';
import { gitBlobId, unseenBodyHold } from '../scripts/ci/unseen-function-bodies.mjs';
import { droppedNames, listFunctions } from '../scripts/ci/list-function-names.mjs';

const ROOT = resolve(__dirname, '..');
const DIR = 'supabase/migrations';
const names = readdirSync(join(ROOT, DIR)).filter((f) => f.endsWith('.sql'));
const read = (name: string) => readFileSync(join(ROOT, DIR, name), 'utf8');
const FIRST = names.find((f) => f.startsWith('20261222185536_'))!;
const LATER = names.find((f) => f.startsWith('20261223065841_'))!;
const LOST = 'horseHoldsOneMemoryOfAnOpponent';
const FN = 'public.fn_ca_horse_option_trial_refused()';
// The later file as #14120 merged it: without the first one's name.
const asMerged = read(LATER).replace(`    '${LOST}',\n`, '');

const OPEN = Date.parse('2026-12-23T13:12:00Z'); // 7:12 AM CST: the window is open
const HEAD = 'b'.repeat(40);

/** The window's answer to #14120 at 7:12 AM, through the real read and write. */
function verdict({
  seen = false,
  sql = asMerged,
  labels = [] as string[],
  body = '',
  isDraft = false,
  headTree = true,
  retired = [] as string[] | null,
} = {}) {
  const path = `${DIR}/${LATER}`;
  const blob = (name: string, text: string) => ({ type: 'blob', path: name, sha: gitBlobId(text) });
  const onMain = [blob(FIRST, read(FIRST))];
  const pr = {
    number: 14120,
    state: 'OPEN',
    isDraft,
    updatedAt: new Date(Math.max(Date.now(), OPEN)).toISOString(), // active, whenever this runs
    baseRefName: 'main',
    headRefOid: HEAD,
    body,
    labels: { nodes: labels.map((name) => ({ name })) },
    files: { totalCount: 1, nodes: [{ path, changeType: 'ADDED' }] },
    commits: { nodes: [{ commit: { status: { contexts: [] } } }] },
  };
  const real = { ...ghRunner };
  ghRunner.pause = () => {};
  ghRunner.exec = ((args: string[]) => {
    const target = args.find((a) => a.startsWith('repos/')) ?? '';
    if (args[1] === 'graphql')
      return JSON.stringify({
        data: { repository: { single: pr, pullRequests: { nodes: [pr], pageInfo: {} } } },
      });
    if (target.endsWith(`trees/main:${DIR}`)) return JSON.stringify({ tree: onMain });
    if (target.endsWith(`trees/${HEAD}:${DIR}`)) {
      if (!headTree) throw new Error('gh: Not Found (HTTP 404)');
      return JSON.stringify({ tree: [...(seen ? onMain : []), blob(LATER, sql)] });
    }
    if (target.endsWith(`trees/${HEAD}:supabase/retired-unapplied`)) {
      if (!retired) throw new Error('gh: Not Found (HTTP 404)');
      return JSON.stringify({ tree: retired.map((name) => blob(name, 'retired')) });
    }
    if (target.includes('/contents/')) return sql;
    return '{}';
  }) as typeof ghRunner.exec;
  try {
    // A repository of its own for each case: the reader keeps what it has read.
    const repo = `o/r${Math.random().toString(36).slice(2)}`;
    return publish(prepare({ repo, number: 14120 }), {
      repo,
      now: () => OPEN,
      cadence: 'three-hourly',
      log: () => {},
    })[0] as { state: string; description: string };
  } finally {
    Object.assign(ghRunner, real);
  }
}

describe('1. the merge window holds a body main changed unseen', () => {
  // Heads are cached by commit for the life of a keeper, so each case has its own.
  it('holds #14120 in its open window and names the function and the migration to carry', () => {
    const held = verdict();
    expect(held.state).toBe('failure');
    expect(held.description).toContain('fn_ca_horse_option_trial_refused');
    expect(held.description).toContain('20261222185536');
    expect(held.description.length).toBeLessThanOrEqual(140);
  });

  it('opens once the branch holds that migration', () => {
    const main = new Map([[`${DIR}/${FIRST}`, 'one']]);
    const files = [{ path: `${DIR}/${LATER}`, changeType: 'ADDED', sql: asMerged }];
    const text = () => read(FIRST);
    const hold = (head: Map<string, string>, mine = files) =>
      unseenBodyHold({ files: mine, main, head, text });
    expect(hold(new Map())).toContain('Merge main');
    expect(hold(new Map(main))).toBeNull();
    // Main's file was corrected in place after the branch: its body is unseen too.
    expect(hold(new Map([[`${DIR}/${FIRST}`, 'older']]))).toContain('Merge main');
    // Another function is nobody's conflict, and the file the pull request itself changes is its own.
    const other = 'CREATE OR REPLACE FUNCTION public.fn_other() RETURNS int AS $$ SELECT 1 $$;';
    expect(hold(new Map(), [{ ...files[0]!, sql: other }])).toBeNull();
    expect(hold(new Map(), [{ ...files[0]!, path: `${DIR}/${FIRST}` }])).toBeNull();
  });

  it('opens when the branch retired that migration, and only that one', () => {
    // 2026-12-24, #14259: moved to supabase/retired-unapplied, it read as unseen for good.
    expect(verdict({ retired: [FIRST] }).state).toBe('success');
    expect(verdict({ retired: ['20260101000000_another.sql'] }).description).toContain(
      'Merge main'
    );
    expect(verdict({ retired: null }).description).toContain('Could not compare');
    // Main's file corrected in place, and still active on the branch: unseen, retired or not.
    const path = `${DIR}/${FIRST}`;
    const hold = unseenBodyHold({
      files: [{ path: `${DIR}/${LATER}`, changeType: 'ADDED', sql: asMerged }],
      main: new Map([[path, 'one']]),
      head: new Map([[path, 'older']]),
      text: () => read(FIRST),
      retired: () => new Set([FIRST]),
    });
    expect(hold).toContain('Merge main');
  });

  it('is not opened by an outage override, and a reading that fails holds', () => {
    const labels = [MERGE_WINDOW_OVERRIDE_LABEL];
    const body = 'Outage override: production is down and this migration restores the cash tables';
    expect(verdict({ labels, body }).description).toContain('Merge main');
    expect(verdict({ headTree: false }).description).toContain('Could not compare');
  });

  it('a push that brings a migration renews every pull request, also away from a window', () => {
    const away = Date.parse('2026-12-23T18:00:00Z');
    expect(pushAction(away, 'three-hourly')).toBe('none');
    expect(pushAction(away, 'three-hourly', true)).toBe('sweep');
    const real = ghRunner.exec;
    const answer = (files: unknown) => {
      ghRunner.exec = (() => JSON.stringify({ files })) as typeof ghRunner.exec;
      return pushBringsMigration('o/r', 'a'.repeat(40), 'c'.repeat(40));
    };
    try {
      expect(answer([{ filename: 'src/x.ts' }])).toBe(false);
      expect(answer([{ filename: `${DIR}/${LATER}` }])).toBe(true);
      // The rule itself changed: everyone waiting under the old one gets a new answer.
      expect(answer([{ filename: 'scripts/ci/non-engine-migration.mjs' }])).toBe(true);
      expect(answer(undefined)).toBe(true);
      expect(pushBringsMigration('o/r', '', '')).toBe(true);
    } finally {
      ghRunner.exec = real;
    }
  });

  it('a push whose run was replaced is still answered by the next one', () => {
    const real = ghRunner.exec;
    try {
      ghRunner.exec = () => JSON.stringify({ workflow_runs: [{ head_sha: 'd'.repeat(40) }] });
      expect(lastAnsweredPush('o/r')).toBe('d'.repeat(40));
      ghRunner.exec = () => {
        throw new Error('403');
      };
      expect(lastAnsweredPush('o/r')).toBeNull();
    } finally {
      ghRunner.exec = real;
    }
    const script = readFileSync(join(ROOT, 'scripts/ci/migration-merge-window.mjs'), 'utf8');
    expect(script).toContain('lastAnsweredPush(repo) ?? process.env.PUSH_BEFORE');
  });

  it('the job holds main and its migrations, and the push it was started by', () => {
    const wf = parse(
      readFileSync(join(ROOT, '.github/workflows/migration-merge-window.yml'), 'utf8')
    );
    const steps = wf.jobs['merge-window'].steps;
    expect(steps[0].with['sparse-checkout'].split('\n')).toContain('supabase/migrations');
    expect(steps[0].with.ref).toBe('${{ github.event.repository.default_branch }}');
    const env = steps.find((s: { env?: unknown }) => s.env).env;
    expect(env.PUSH_BEFORE).toBe('${{ github.event.before }}');
    expect(env.PUSH_AFTER).toBe('${{ github.sha }}');
  });
});

describe('2. a function that is only a list never loses a name unsaid', () => {
  const first = { name: FIRST, sql: read(FIRST) };

  it('names what #14120 dropped, and accepts the corrected file', () => {
    expect(listFunctions(read(LATER)).get(FN)).toContain(LOST);
    expect(droppedNames([{ name: LATER, sql: asMerged }, first])).toEqual([
      `${LATER} drops '${LOST}' from ${FN}, which ${FIRST} lists`,
    ]);
    expect(droppedNames([first, { name: LATER, sql: read(LATER) }])).toEqual([]);
  });

  it('accepts a drop the file declares with a reason', () => {
    const said = `-- @drops-from-list: public.fn_ca_horse_option_trial_refused '${LOST}'`;
    const drops = (line: string) =>
      droppedNames([first, { name: LATER, sql: `${line}\n${asMerged}` }]).length;
    expect(drops(`${said} the option is retired`)).toBe(0);
    expect(drops(said)).toBe(1);
  });

  it('reads every form of a whole list the Horse options and the guard list use', () => {
    const entries = (version: string) => {
      const [fns] = names.filter((f) => f.startsWith(version)).map((f) => listFunctions(read(f)));
      return fns!;
    };
    const pairs = entries('20261202223138').get('public.fn_ca_horse_option_pairs()')!;
    expect(pairs).toHaveLength(6);
    expect(pairs).toContain('omahaRiverBluffRollIsPriced, omahaRiverBluffIsPricedOnPeopleFolds');
    const watched = entries('20261203210827').get('public.fn_ca_guard_watchlist()')!;
    expect(watched).toContain('fn_ca_cron_failure_watch');
  });

  it('holds for every migration in the repository', () => {
    expect(droppedNames(names.map((name) => ({ name, sql: read(name) })))).toEqual([]);
  }, 60_000);
});
