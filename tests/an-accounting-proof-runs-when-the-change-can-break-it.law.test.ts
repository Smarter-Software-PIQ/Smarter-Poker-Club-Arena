/**
 * LAW: an accounting proof runs whenever the change can break it, and one it cannot break takes no machine.
 *
 * On 2026-12-30 one touched input ran all 266 PostgreSQL proofs on ten machines, 136 machine minutes, while
 * 591 jobs waited. scripts/ci/accounting-suites.mjs now reads each proof to find what it can notice.
 *
 * A proof left out by mistake is a money bug nobody sees until main's next scheduled run. So this holds the
 * reading against the real workflow and the real files, holds every "cannot tell" to "run all of them", and
 * holds the step on its own machine to leaving out exactly what the plan named, word for word.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import {
  accountingPlan,
  accountingSteps,
  changedObjects,
  closure,
  keyOf,
  leftOut,
  pathsOf,
  readsEveryMigration,
  sources,
  suitesOf,
  together,
  uploadsOf,
} from '../scripts/ci/accounting-suites.mjs';
import { accountingCanNotice, trackedFiles } from '../scripts/ci/affected-tests.mjs';
import { allShards } from './helpers/ciShards';

const ROOT = resolve(__dirname, '..');
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');
const workflow = read('.github/workflows/ci.yml');
const ci = parse(workflow);
const job = ci.jobs.accounting_postgres;
const steps = accountingSteps(workflow)!;
const suites = suitesOf(steps);
const oneLine = (value: unknown) =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();

type Changed = { path: string; status: string; sql?: string | null };
let context: any;
let owned: Set<string>[];
const plan = (...files: Changed[]) => accountingPlan(files, context);
const everything = (answer: any) =>
  answer.accounting_shards === undefined && answer.accounting !== false;
const runs = (answer: any, name: RegExp) => {
  if (everything(answer)) return true;
  const out = new Set(String(answer.accounting_not_due ?? '').split(' '));
  const found = suites.filter((step: any) => name.test(step.name));
  expect(found.length, String(name)).toBeGreaterThan(0);
  return found.every((step: any) => !out.has(keyOf(step)));
};

beforeAll(() => {
  const tracked = trackedFiles(ROOT);
  const src = sources(ROOT, tracked, (path: string) =>
    // A sparse checkout may lack a file git tracks; the planner itself refuses that and runs everything.
    existsSync(join(ROOT, path)) ? read(path) : ''
  );
  const npm = JSON.parse(read('package.json')).scripts;
  context = { steps, src, npm, known: (path: string) => accountingCanNotice([path]) };
  owned = suites.map((step: any) => closure(src, step, npm).files);
}, 240_000);

describe('the workflow is read as it is', () => {
  it('step for step, against a real YAML reader', () => {
    expect(steps).toHaveLength(job.steps.length);
    job.steps.forEach((real: any, i: number) => {
      const mine = steps[i] as any;
      expect(mine.name).toBe(real.name);
      expect(mine.id, real.name).toBe(real.id);
      expect(oneLine(mine.if), real.name).toBe(oneLine(real.if));
      expect((mine.run ?? '').trimEnd(), real.name).toBe((real.run ?? '').trimEnd());
      if (real.uses?.startsWith('actions/upload-artifact'))
        expect(pathsOf(mine)).toEqual(
          real.with.path
            .trim()
            .split('\n')
            .map((line: string) => line.trim().replace('${{ runner.temp }}', '<temp>'))
        );
    });
    expect(new Set(suites.map(keyOf)).size).toBe(suites.length);
  });

  it('every proof was found to read at least the file it starts', () => {
    suites.forEach((step: any, i: number) => {
      const starts = [
        ...step.run.matchAll(/(?:scripts|tests|operations)\/[\w./-]+\.(?:py|sh|mjs)\b/g),
      ].map((m) => m[0]);
      for (const path of starts) expect([...owned[i]], step.name).toContain(path);
      expect(owned[i].size, step.name).toBeGreaterThan(0);
    });
  });
});

describe('a proof runs when the change can break it', () => {
  it('for every file the workflow itself names, one at a time', () => {
    suites.forEach((step: any, i: number) => {
      for (const path of owned[i])
        if (
          /^(?:scripts|tests\/sql|operations)\/.*\.(?:py|sh|sql)$/.test(path) &&
          step.run.includes(path)
        )
          expect(
            runs(plan({ path, status: 'M' }), new RegExp(`^${step.name.replace(/\W/g, '.')}$`)),
            path
          ).toBe(true);
    });
  }, 600_000);

  it('for a migration it installs, however it asks for it', () => {
    const installs: [string, RegExp][] = [
      // Named in the step, by a search for part of the name, by its version alone.
      ['20261012181905_scoped_club_launch_reset_and_guarded_recovery', /^Scoped launch reset/],
      [
        '20260924025555_one_capability_registry_and_accepted_event_continuation',
        /^Kill pot table settings/,
      ],
      ['20261013182759', /^Initial weekly first week evaluates/],
    ];
    for (const [name, proof] of installs) {
      const path = trackedFiles(ROOT).find((p) => p.startsWith(`supabase/migrations/${name}`))!;
      expect(path, name).toBeTruthy();
      expect(
        runs(
          plan({ path, status: 'M', sql: 'SELECT public.nothing_known();CREATE TABLE zz_none();' }),
          proof
        ),
        name
      ).toBe(true);
    }
  });

  it('for a new migration that redefines a function it installs or calls', () => {
    const answer = plan({
      path: 'supabase/migrations/20991231000000_new.sql',
      status: 'A',
      sql: 'CREATE OR REPLACE FUNCTION public.fn_lightning_match_plan(x int) RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;',
    });
    expect(everything(answer)).toBe(false);
    expect(runs(answer, /^Lightning Phases 6 and 7 match every legal hand/)).toBe(true);
    expect(runs(answer, /^Lightning Phase 11 remediation proves the TypeScript matcher/)).toBe(
      true
    );
    expect(answer.accounting_not_due!.split(' ').length).toBeGreaterThan(100);
  });

  it('for any migration at all, when it looks through all of them', () => {
    const answer = plan({
      path: 'supabase/migrations/20991231000000_new.sql',
      status: 'A',
      sql: 'CREATE TABLE public.a_table_nobody_knows_yet (id int);',
    });
    expect(runs(answer, /^A message commits notification intent/)).toBe(true);
    expect(readsEveryMigration("for p in sorted(MIG.glob('*.sql')):")).toBe(true);
    expect(readsEveryMigration('const files = readdirSync(migrationsDir)')).toBe(true);
    expect(readsEveryMigration("next((R/'supabase/migrations').glob('*_one_name_only.sql'))")).toBe(
      false
    );
    expect(readsEveryMigration('output = args.output\nif any(output.iterdir()):')).toBe(false);
  });

  it('for the engine source it compiles', () => {
    const answer = plan({ path: 'server/src/engine/LightningMatcher.ts', status: 'M' });
    const readers = suites.filter((_: any, i: number) =>
      owned[i].has('server/src/engine/LightningMatcher.ts')
    );
    if (readers.length)
      for (const step of readers)
        expect(
          everything(answer) || !answer.accounting_not_due!.split(' ').includes(keyOf(step))
        ).toBe(true);
    // The opponent memory proof compiles its own engine files.
    expect(
      runs(
        plan({ path: 'server/src/engine/HorseLogic.ts', status: 'M' }),
        /^Durable variant-scoped opponent memory/
      )
    ).toBe(true);
  });

  it('together with the proof whose file or outcome it uses', () => {
    const groups = together(steps, context.src, context.npm);
    const at = (name: RegExp) => groups[suites.findIndex((step: any) => name.test(step.name))];
    expect(at(/^BBJ bank replay/)).toBe(at(/^Bind BBJ qualification/));
    expect(at(/^Bind available BBJ/)).toBe(at(/^BBJ bank replay/));
    expect(at(/^Build the exact native pg_cron/)).toBe(at(/^Cash checker evidence/));
    // An evidence upload never finds one owner run and another left out.
    for (const upload of steps.filter((s: any) => s.uses?.startsWith('actions/upload-artifact'))) {
      const owners = suites.flatMap((step: any, i: number) =>
        uploadsOf(steps, step).includes(upload) ? [groups[i]] : []
      );
      expect(owners.length, upload.name).toBeGreaterThan(0);
      expect(new Set(owners).size, upload.name).toBe(1);
    }
  });

  it('and the isolation tool is built wherever a proof runs beside it', () => {
    const answer = plan({ path: 'scripts/ci/test-hand-submission.py', status: 'M' });
    expect(answer.accounting_shards).toContain(4);
    expect(runs(answer, /^Build the matching native PostgreSQL isolation/)).toBe(true);
  });
});

describe('when it cannot tell, all of them run', () => {
  it.each([
    ['nothing could be read', null],
    ['an empty change', []],
    ['the workflow', [{ path: '.github/workflows/ci.yml', status: 'M' }]],
    ['an action', [{ path: '.github/actions/install-postgres-17/install.sh', status: 'M' }]],
    ['the rule itself', [{ path: 'scripts/ci/accounting-suites.mjs', status: 'M' }]],
    ['the shell of the steps', [{ path: 'scripts/ci/accounting-step.sh', status: 'M' }]],
    ['the packages', [{ path: 'package-lock.json', status: 'M' }]],
    ['a deleted input', [{ path: 'scripts/ci/test-hand-submission.py', status: 'D' }]],
    ['an input no proof owns', [{ path: 'infra/nobody-starts-this-postgres.py', status: 'A' }]],
    [
      'a migration that names nothing',
      [{ path: 'supabase/migrations/20991231000000_x.sql', status: 'A', sql: 'SELECT 1;' }],
    ],
  ])('%s', (_, files) => {
    const answer = accountingPlan(files as any, {
      ...context,
      known: (p: string) => /postgres/.test(p) || context.known(p),
    });
    expect(everything(answer), answer.why).toBe(true);
    expect(answer.why).toMatch(/^all 2\d\d accounting proofs: /);
  });

  it('a file that is tracked and cannot be opened stops the plan', () => {
    const src = sources(ROOT, trackedFiles(ROOT), () => {
      throw new Error('not here');
    });
    expect(() => closure(src, suites[0], {})).toThrow('not here');
  });

  it('no plan means ten whole shards, and a red or missing one is red', () => {
    expect(allShards(job.strategy.matrix.shard)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(job.strategy.matrix.shard).toContain('needs.changes.outputs.accounting_shards');
    // No shard has a condition of its own: the matrix is the due shards, and its result is all of them.
    expect(oneLine(job.if)).not.toContain('matrix.');
    expect(job['continue-on-error']).toBeUndefined();
    for (const step of job.steps)
      if (step.run) expect(step['continue-on-error'], step.name).toBeUndefined();
    const gate = ci.jobs.server.steps[0];
    expect(gate.env.ACCOUNTING_RESULT).toBe('${{ needs.accounting_postgres.result }}');
    const verdict = (over: Record<string, string>) =>
      spawnSync('bash', ['-e', '-c', gate.run], {
        env: {
          PATH: process.env.PATH!,
          MATRIX_RESULT: 'success',
          READERS_RESULT: 'skipped',
          LISTED_RESULT: 'skipped',
          DIFF_RESULT: 'success',
          SERVER_CHANGED: 'true',
          ENGINE_CHANGED: 'true',
          HEAD_CURRENT: 'true',
          CI_EVENT_NAME: 'pull_request',
          ACCOUNTING_CAN_NOTICE: '',
          ...over,
        },
      }).status;
    expect(verdict({ ACCOUNTING_RESULT: 'success' })).toBe(0);
    for (const ACCOUNTING_RESULT of ['failure', 'cancelled', 'skipped', ''])
      expect(verdict({ ACCOUNTING_RESULT }), ACCOUNTING_RESULT).toBe(1);
  });

  it('main runs all of them on its schedule', () => {
    expect(oneLine(job.if)).toContain("github.event_name == 'schedule'");
    // `changes` does not run there, so there is no plan and nothing is left out.
    expect(ci.jobs.changes.if).not.toContain('schedule');
    expect(read('.github/workflows/a-red-main-is-paged.yml')).toContain(
      "workflow_run.event == 'schedule'"
    );
  });
});

describe('the step on its own machine', () => {
  it('is the shell of every step, given the plan', () => {
    expect(job.defaults.run.shell).toBe(
      'bash ${{ github.workspace }}/scripts/ci/accounting-step.sh {0}'
    );
    expect(job.env.ACCOUNTING_NOT_DUE).toBe('${{ needs.changes.outputs.accounting_not_due }}');
  });

  const shell = (script: string, notDue: string, temp: string) => {
    const file = join(temp, 'script.sh');
    writeFileSync(file, script);
    return spawnSync('bash', [join(ROOT, 'scripts/ci/accounting-step.sh'), file], {
      encoding: 'utf8',
      cwd: temp,
      env: {
        PATH: process.env.PATH!,
        GITHUB_WORKSPACE: temp,
        RUNNER_TEMP: temp,
        GITHUB_RUN_ID: '9',
        GITHUB_RUN_ATTEMPT: '1',
        ACCOUNTING_NOT_DUE: notDue,
      },
    });
  };

  it('leaves out what was named, says so, and leaves its evidence upload a note', () => {
    const temp = mkdtempSync(join(tmpdir(), 'proof-'));
    try {
      mkdirSync(join(temp, '.github/workflows'), { recursive: true });
      writeFileSync(join(temp, '.github/workflows/ci.yml'), workflow);
      for (const upload of steps.filter((s: any) =>
        /if-no-files-found: error/.test(s.with ?? '')
      )) {
        const step: any = suites.find((s: any) => uploadsOf(steps, s).includes(upload))!;
        const script = step.run
          .replaceAll('${{ runner.temp }}', temp)
          .replace(/\$\{\{ github\.run_id \}\}/g, '9')
          .replace(/\$\{\{ github\.run_attempt \}\}/g, '1');
        const ran = shell(script, keyOf(step), temp);
        expect(ran.status, step.name).toBe(0);
        expect(ran.stdout, step.name).toContain(`NOT DUE: this change cannot reach "`);
        for (const path of pathsOf(upload)) {
          const place = join(
            temp,
            path
              .replace('<temp>', '.')
              .replace('${{ github.run_id }}', '9')
              .replace('${{ github.run_attempt }}', '1')
              .replaceAll('*', 'not-due')
          );
          expect(existsSync(place), `${upload.name}: ${path}`).toBe(true);
        }
      }
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  }, 120_000);

  it('runs everything else exactly as GitHub would: another step, a changed step, no plan', () => {
    const temp = mkdtempSync(join(tmpdir(), 'proof-'));
    try {
      mkdirSync(join(temp, '.github/workflows'), { recursive: true });
      writeFileSync(join(temp, '.github/workflows/ci.yml'), workflow);
      const all = suites.map(keyOf).join(' ');
      expect(shell('echo ran; exit 4', all, temp)).toMatchObject({ status: 4, stdout: 'ran\n' });
      // `bash -e`: the first failing command ends it.
      expect(shell('false\necho ran', all, temp)).toMatchObject({ status: 1, stdout: '' });
      expect(shell('echo ran', '', temp)).toMatchObject({ status: 0, stdout: 'ran\n' });
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
    const one: any = suites.find((s: any) => s.name.startsWith('MTT lobby'))!;
    expect(leftOut(steps, one.run, new Set([keyOf(one)]))).toBeTruthy();
    expect(leftOut(steps, `${one.run} --more`, new Set([keyOf(one)]))).toBeNull();
    // The plan judged an older text of this step.
    expect(leftOut(steps, one.run, new Set([keyOf({ ...one, run: 'old' })]))).toBeNull();
  });
});

it('a migration is known by what it defines, and by what it calls when it builds its SQL', () => {
  expect([
    ...changedObjects(
      'CREATE OR REPLACE FUNCTION public.fn_a() ...; ALTER TABLE IF EXISTS ONLY public.clubs ADD x int;'
    ),
  ]).toEqual(['fn_a', 'clubs']);
  expect([
    ...changedObjects(
      "DO $$ BEGIN EXECUTE replace(pg_get_functiondef('public.fn_b'::regproc),'x','y'); END $$;"
    ),
  ]).toEqual(['fn_b']);
  expect([...changedObjects('-- CREATE FUNCTION fn_c()\nSELECT 1;')]).toEqual([]);
});
