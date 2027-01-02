/**
 * LAW: AN OLDER MERGED MIGRATION INSTALLS FIRST, BY CONSTRUCTION
 * (incident 90972d77, 2026-11-21).
 *
 * At 04:15 UTC four Apply Merged Migration runs released by the same hold
 * started within two seconds; 20261121024624 installed before
 * 20261121005533, whose switch-list chain guard then refused it, and the
 * install watch paged MergedMigrationNotInstalled. The applier's queue runs
 * files in run-id (dispatch) order, and dispatch order is not version order.
 *
 * The first answer (#11619) was a 300 s dispatcher wait, which an older run
 * slower than the budget still beat. The guarantee pinned here has no clock:
 *   1. the applier's runs stay serialized (per-file groups, never cancelled,
 *      plus the run-id queue step);
 *   2. each run installs every OLDER ordinary file on main that production
 *      does not hold, oldest first, once each through the same applier, and
 *      sends its own file only if all of them installed, or (2026-12-26) if it
 *      is provably independent of each one that was refused
 *      (a-refused-migration-holds-only-its-dependents.law.test.ts);
 *   3. a daily-maintenance window file is never sent by this path and never
 *      holds a later ordinary file back; a SUPERSEDED file never installs.
 * Pinned with a model of the queue over every dispatch order, and against the
 * workflow and dispatcher sources.
 */
import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { parse } from 'yaml';
import { provideGnuDate } from './helpers/gnuDate';
import {
  exactInstalledTarget,
  isAlreadyInstalledTarget,
  drainNewerBlocked,
  installOlderFirst,
  pendingNewerDrainFiles,
  pendingOlderFiles,
  BATCH_BUDGET_MS,
  MAX_OLDER,
  ORDER_FLOOR,
} from '../scripts/ci/install-older-merged-first.mjs';

const ROOT = resolve(__dirname, '..');
const read = (p: string) => readFileSync(resolve(ROOT, p), 'utf8');
const APPLIER = parse(read('.github/workflows/apply-merged-migration.yml'));
const APPLY_RUN: string = APPLIER.jobs.apply.steps.find(
  (s: { id?: string }) => s.id === 'apply'
).run;
const DISPATCHER = parse(read('.github/workflows/dispatch-merged-migrations.yml'));
const SHELL = read('.github/scripts/dispatch-merged-migrations.sh');

const ORDINARY = 'BEGIN;\nSELECT 1;\nCOMMIT;\n';
const WINDOW = '-- @install-window: daily-maintenance\nBEGIN;\nSELECT 1;\nCOMMIT;\n';

const A = '20261121005533_horse_option_switch_a.sql';
const B = '20261121020000_unrelated_b.sql';
const C = '20261121024624_horse_option_switch_c.sql';
const D = '20261121032246_later_d.sql';

function planFor(
  target: string,
  files: Record<string, string>,
  installed: { version: string; name: string }[] = []
) {
  return pendingOlderFiles({
    target,
    files: Object.keys(files),
    readSql: (f: string) => files[f],
    installed,
  });
}

describe('which older files a run installs first', () => {
  it('every older ordinary file production lacks, oldest first, never the target or a newer one', () => {
    const files = { [D]: ORDINARY, [C]: ORDINARY, [A]: ORDINARY, [B]: ORDINARY };
    expect(planFor(C, files).install).toEqual([A, B]);
    expect(planFor(A, files).install).toEqual([]);
  });

  it('a file production holds by version, name or truncated name is never sent again', () => {
    const long = `20261121010101_${'x'.repeat(60)}.sql`;
    const files = { [A]: ORDINARY, [B]: ORDINARY, [long]: ORDINARY, [C]: ORDINARY };
    const installed = [
      { version: '20261121005533', name: 'other' },
      { version: '20261121999999', name: 'unrelated_b' },
      { version: '20261121888888', name: 'x'.repeat(55) },
    ];
    expect(planFor(C, files, installed).install).toEqual([]);
  });

  it('a window file stays QUEUED for the 04:00 route and does not hold a later file back', () => {
    const plan = planFor(C, { [A]: WINDOW, [B]: ORDINARY, [C]: ORDINARY });
    expect(plan.install).toEqual([B]);
    expect(plan.windowQueued).toEqual([A]);
  });

  it('a SUPERSEDED file never installs', () => {
    const plan = planFor(C, {
      [A]: `-- SUPERSEDED BY 20261121024624\n${ORDINARY}`,
      [B]: ORDINARY,
      [C]: ORDINARY,
    });
    expect(plan.install).toEqual([B]);
    expect(plan.superseded).toEqual([A]);
  });

  it('nothing below the floor, where history was recorded under other versions', () => {
    expect(ORDER_FLOOR).toBe('20261110000000');
    const old = '20261109235959_recorded_elsewhere.sql';
    const legacy = '20260827_horses_are_players_law.sql';
    expect(planFor(C, { [old]: ORDINARY, [legacy]: ORDINARY, [C]: ORDINARY }).install).toEqual([]);
  });
});

describe('the target is sent only after every older file installed, or is provably independent of the refused one', () => {
  const quiet = () => {};
  it('sends older files oldest first, once each', async () => {
    const sent: string[] = [];
    const code = await installOlderFirst({
      target: C,
      plan: { install: [A, B], windowQueued: [], superseded: [] },
      send: (f: string) => (sent.push(f), 0),
      log: quiet,
    });
    expect(code).toBe(0);
    expect(sent).toEqual([A, B]);
  });

  it('a refused older file whose text gives no proof stops the run: REFUSED, nothing after it, target not sent', async () => {
    const sent: string[] = [];
    const code = await installOlderFirst({
      target: C,
      plan: { install: [A, B], windowQueued: [], superseded: [] },
      send: (f: string) => (sent.push(f), f === A ? 1 : 0),
      log: quiet,
    });
    expect(code).toBe(1);
    expect(sent).toEqual([A]);
  });

  it('an unknown older outcome is UNKNOWN (3), never folded into refused or ok', async () => {
    const code = await installOlderFirst({
      target: C,
      plan: { install: [A], windowQueued: [], superseded: [] },
      send: () => 3,
      log: quiet,
    });
    expect(code).toBe(3);
  });

  // 2026-12-22: one refused head held 18 merged migrations. A count cap that
  // sent nothing meant no later run could ever empty the queue.
  const backlog = Array.from({ length: 18 }, (_, i) => `202611210100${10 + i}_f${i}.sql`);
  const run = async (cost: number, install = backlog) => {
    let now = 0;
    const sent: string[] = [];
    const lines: string[] = [];
    const code = await installOlderFirst({
      target: D,
      plan: { install, windowQueued: [], superseded: [] },
      send: (f: string) => ((now += cost), sent.push(f), 0),
      log: (m: string) => lines.push(m),
      clock: () => now,
    });
    return { code, sent, log: lines.join('\n') };
  };

  it('a backlog that fits the run installs whole, oldest first, and then the target', async () => {
    const { code, sent } = await run(8_000);
    expect(code).toBe(0);
    expect(sent).toEqual(backlog);
  });

  it('a backlog that outlasts the run installs its oldest files, never the target, and the next runs finish it', async () => {
    let left = backlog;
    let runs = 0;
    for (; ; runs += 1) {
      const { code, sent, log } = await run(40_000, left);
      expect(sent).toEqual(left.slice(0, sent.length));
      expect(sent.length).toBeGreaterThanOrEqual(Math.min(MAX_OLDER, left.length));
      left = left.slice(sent.length);
      if (code === 0) break;
      expect(code).toBe(1);
      expect(log).toContain(`The next run goes on from ${left[0]}`);
      expect(runs).toBeLessThan(6);
    }
    expect(left).toEqual([]);
  });

  it('both phases fit the job: queue 15, one admission wait 12, and two batch budgets', () => {
    expect(15 + 12 + (2 * BATCH_BUDGET_MS) / 60_000).toBeLessThan(35);
  });

  it('a stranded backlog drains whole after its head is fixed, within the same budget', async () => {
    for (const [cost, count] of [
      [8_000, 18],
      [60_000, MAX_OLDER],
    ]) {
      let now = 0;
      const sent: string[] = [];
      const code = await drainNewerBlocked({
        target: A,
        plan: {
          install: backlog,
          windowQueued: [],
          superseded: [],
          deferredByCycle: [],
          heldByFreeze: false,
        },
        send: (f: string) => ((now += cost), sent.push(f), 0),
        log: () => {},
        clock: () => now,
      });
      expect(code).toBe(0);
      expect(sent).toEqual(backlog.slice(0, count));
    }
  });

  it('an unreadable history is REFUSED with nothing sent', async () => {
    const r = spawnSync(
      process.execPath,
      ['scripts/ci/install-older-merged-first.mjs', '--migration', C],
      { cwd: ROOT, encoding: 'utf8', env: { PATH: process.env.PATH ?? '' } }
    );
    expect(r.status).toBe(1);
    expect(r.stdout).toContain('REFUSED: could not read production');
  });
});

/**
 * A model of the real queue: runs execute one at a time in run-id (dispatch)
 * order; each installs its older pending files through the same rule, then
 * its own file, and a file production already holds answers ALREADY-APPLIED.
 */
async function simulate(dispatchOrder: string[], files: Record<string, string>) {
  const installed: { version: string; name: string }[] = [];
  const order: string[] = [];
  const has = (f: string) => installed.some((r) => r.version === f.slice(0, 14));
  const install = (f: string) => {
    if (has(f)) return 0; // ALREADY-APPLIED
    installed.push({ version: f.slice(0, 14), name: f.slice(15, -4) });
    order.push(f);
    return 0;
  };
  for (const target of dispatchOrder) {
    const plan = planFor(target, files, installed);
    const code = await installOlderFirst({ target, plan, send: install, log: () => {} });
    if (code === 0) install(target);
  }
  return order;
}

function permutations<T>(xs: T[]): T[][] {
  if (xs.length <= 1) return [xs];
  return xs.flatMap((x, i) =>
    permutations([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [x, ...p])
  );
}

describe('every dispatch order installs in version order', () => {
  const files = { [A]: ORDINARY, [B]: ORDINARY, [C]: ORDINARY, [D]: ORDINARY };

  it('the 04:15 race: the newer run first still installs the older file first', async () => {
    expect(await simulate([C, A], { [A]: ORDINARY, [C]: ORDINARY })).toEqual([A, C]);
  });

  it('all 24 orders of four merged files', async () => {
    for (const p of permutations([A, B, C, D]))
      expect(await simulate(p, files), p.join(' ')).toEqual([A, B, C, D]);
  });

  it('a lost or never-started older run is still installed by the next newer run', async () => {
    expect(await simulate([D], files)).toEqual([A, B, C, D]);
  });

  it('a single shared concurrency group would lose a file, which is why it is not used', async () => {
    // GitHub keeps one PENDING run per group and a newer pending run replaces
    // it. Running C, pending D, then A joins: D is replaced by A, and A's
    // "install everything up to A" never reaches D.
    const running = C;
    let pending: string | null = D;
    pending = A; // A replaces D
    const ran = [running, pending];
    const order = await simulate(ran, files);
    expect(order).not.toContain(D);
  });
});

describe('the workflows carry the guarantee', () => {
  it('applier runs stay serialized: per-file group, never cancelled, run-id queue', () => {
    expect(APPLIER.concurrency).toEqual({
      group:
        'apply-merged-migration-${{ inputs.migration || github.event.client_payload.migration }}',
      'cancel-in-progress': false,
    });
    expect(APPLY_RUN).toContain('select(.id < $GITHUB_RUN_ID and .status != \\"completed\\")');
  });

  it('the older files install after the queue and before the target, and a failure sends nothing more', () => {
    const queue = APPLY_RUN.indexOf('deadline=$(( $(date +%s) + 900 ))');
    const older = APPLY_RUN.indexOf('node scripts/ci/install-older-merged-first.mjs');
    const target = APPLY_RUN.indexOf('node scripts/ci/apply-recorded-migration.mjs');
    expect(queue).toBeGreaterThan(0);
    expect(older).toBeGreaterThan(queue);
    expect(target).toBeGreaterThan(older);
    const between = APPLY_RUN.slice(older, target);
    expect(between).toContain('code=${PIPESTATUS[0]}');
    expect(between).toMatch(
      /if \[\[ "\$code" != "0" \]\]; then\n\s+echo "code=\$code" >> "\$GITHUB_OUTPUT"\n\s*exit "\$code"\n\s*fi/
    );
    // A check-only run checks the older files only too.
    expect(between).toContain("&& '--dry-run' || ''");
  });

  it('no dispatcher timing gate remains; the dispatcher reads Actions only for the applier state', async () => {
    expect(existsSync(resolve(ROOT, 'scripts/ci/await-older-merged-applies.mjs'))).toBe(false);
    expect(SHELL).not.toContain('await-older-merged-applies');
    // actions: read is for the switched-off-applier HELD check only, never to time a send.
    expect(DISPATCHER.permissions).toEqual({
      actions: 'read',
      contents: 'write',
      issues: 'write',
      'pull-requests': 'write',
    });
    expect(SHELL).not.toMatch(/actions\/workflows\/apply-merged-migration\.yml\/runs/);
  });

  it('the older-files step never sends a window file and never takes the window route', () => {
    const src = read('scripts/ci/install-older-merged-first.mjs');
    expect(src).toContain('declaresMaintenanceWindow(sql)');
    expect(src).not.toContain('--maintenance-window');
    expect(src).not.toContain('--owner-window');
  });

  it('the workflow drains stranded newer ordinary files after the target succeeds (incidents 13ba4d28 / c1b92486)', () => {
    const target = APPLY_RUN.indexOf('node scripts/ci/apply-recorded-migration.mjs');
    const drain = APPLY_RUN.indexOf('--drain-newer');
    expect(target).toBeGreaterThan(0);
    expect(drain).toBeGreaterThan(target);
    const afterTarget = APPLY_RUN.slice(target);
    expect(afterTarget).toContain('if [[ "$code" == "0" ]]');
    expect(afterTarget).toContain('--drain-newer');
  });

  it('refreshes the default branch after the queue wait and before install-older-merged-first (incident 87465f61)', () => {
    // 2026-12-07: run 47899465909 waited in the queue while 20261207164125 and
    // 20261207180824 merged during a GitHub Actions startup_failure/ghost-queue
    // blip. Running install-older-merged-first against the stale checkout
    // missed both older migrations and left them stranded for 3 hours.
    const queueDone = APPLY_RUN.indexOf('  sleep 15\ndone');
    const refresh = APPLY_RUN.indexOf('git fetch --no-tags --depth=1 origin "$default_branch"');
    const older = APPLY_RUN.indexOf('node scripts/ci/install-older-merged-first.mjs');
    expect(queueDone).toBeGreaterThan(0);
    expect(refresh).toBeGreaterThan(queueDone);
    expect(older).toBeGreaterThan(refresh);
    const block = APPLY_RUN.slice(queueDone, older);
    expect(block).toContain('git checkout --detach FETCH_HEAD');
    expect(block).toContain('if [[ "${GITHUB_REF_NAME:-}" == "$default_branch" ]]');
    expect(block).toContain(
      '[apply] REFUSED: could not refresh $default_branch after the queue wait'
    );
  });
});

describe('fixing a head-of-queue migration drains stranded newer files without breaking freeze or cycle holds', () => {
  const HEAD_FIXED = '20261202003520_rejoin_floor_follows_returning_players_actual_exit_stack.sql';
  const STRANDED = '20261202013927_weekly_pnl_precertify_alerts_close_on_completed_week.sql';
  const NEW_IN_DEFERRAL = '20261202045500_merged_inside_deferral.sql';
  const WINDOW_NEWER = '20261202020000_window_newer.sql';
  const SUPERSEDED_NEWER = '20261202015000_superseded_newer.sql';

  it('Dec 2 incident replay: at 05:06Z (23:06 CST, 39m before nightly freeze), draining after 20261202003520 installs stranded 20261202013927 while keeping newly deferred files held', async () => {
    const files = {
      [HEAD_FIXED]: ORDINARY,
      [STRANDED]: ORDINARY,
      [NEW_IN_DEFERRAL]: ORDINARY,
      [WINDOW_NEWER]: WINDOW,
      [SUPERSEDED_NEWER]: `-- SUPERSEDED BY 20261202045500\n${ORDINARY}`,
    };
    const plan = pendingNewerDrainFiles({
      target: HEAD_FIXED,
      files: Object.keys(files),
      readSql: (f) => files[f],
      installed: [{ version: '20261202003520', name: 'rejoin_floor' }],
      nowMs: Date.parse('2026-12-02T05:06:39Z'), // 23:06:39 CST (01:00 cycle deferral started 04:30Z)
      cadence: 'three-hourly',
    });
    expect(plan.heldByFreeze).toBe(false);
    expect(plan.install).toEqual([STRANDED]);
    expect(plan.deferredByCycle).toEqual([NEW_IN_DEFERRAL]);
    expect(plan.windowQueued).toEqual([WINDOW_NEWER]);
    expect(plan.superseded).toEqual([SUPERSEDED_NEWER]);

    const sent: string[] = [];
    const code = await drainNewerBlocked({
      target: HEAD_FIXED,
      plan,
      send: (f: string) => (sent.push(f), 0),
      log: () => {},
    });
    expect(code).toBe(0);
    expect(sent).toEqual([STRANDED]);
  });

  it('never drains inside the 23:45-04:15 Chicago nightly release schema freeze without an explicit override', async () => {
    const files = { [HEAD_FIXED]: ORDINARY, [STRANDED]: ORDINARY };
    const plan = pendingNewerDrainFiles({
      target: HEAD_FIXED,
      files: Object.keys(files),
      readSql: (f) => files[f],
      installed: [{ version: '20261202003520', name: 'rejoin_floor' }],
      nowMs: Date.parse('2026-12-02T07:12:00Z'), // 01:12 CST (inside nightly freeze)
      cadence: 'three-hourly',
    });
    expect(plan.heldByFreeze).toBe(true);
    expect(plan.install).toEqual([]);
    const sent: string[] = [];
    expect(
      await drainNewerBlocked({
        target: HEAD_FIXED,
        plan,
        send: (f: string) => (sent.push(f), 0),
        log: () => {},
      })
    ).toBe(0);
    expect(sent).toEqual([]);
  });

  it('outside freeze and cycle deferral, drains newer pending files in ascending order and sends nothing unproven past a refusal', async () => {
    const files = { [HEAD_FIXED]: ORDINARY, [STRANDED]: ORDINARY, [NEW_IN_DEFERRAL]: ORDINARY };
    const plan = pendingNewerDrainFiles({
      target: HEAD_FIXED,
      files: Object.keys(files),
      readSql: (f) => files[f],
      installed: [{ version: '20261202003520', name: 'rejoin_floor' }],
      nowMs: Date.parse('2026-12-02T16:15:00Z'), // 10:15 CST (open window)
      cadence: 'three-hourly',
    });
    expect(plan.install).toEqual([STRANDED, NEW_IN_DEFERRAL]);
    const sent: string[] = [];
    const code = await drainNewerBlocked({
      target: HEAD_FIXED,
      plan,
      send: (f: string) => {
        sent.push(f);
        return f === STRANDED ? 1 : 0;
      },
      log: () => {},
    });
    expect(code).toBe(1);
    expect(sent).toEqual([STRANDED]);
  });
});

describe('an earlier drain already committed this exact queued target', () => {
  const file = '20261229145200_treasury_selftest_monday_close_grace_window.sql';
  it('requires version, full slug and exact bytes before reporting a duplicate', () => {
    const sql = 'select 1;\n';
    const row = {
      version: '20261229145200',
      name: 'treasury_selftest_monday_close_grace_window',
      target_md5: createHash('md5').update(sql).digest('hex'),
    };
    expect(exactInstalledTarget(file, [row], () => sql)).toBe(true);
    expect(exactInstalledTarget(file, [row], () => sql.trim())).toBe(false);
    for (const rows of [
      [],
      [row, row],
      [{ ...row, version: '20261229145201' }],
      [{ ...row, name: 'other' }],
      [{ ...row, target_md5: null }],
    ]) {
      expect(exactInstalledTarget(file, rows, () => sql)).toBe(false);
    }
  });
  it('runs the real workflow branch without a database, preserving recovery and the later drain', () => {
    const start = APPLY_RUN.indexOf('if [[ "${#recovery_args[@]}" -eq 0 && -z');
    const end = APPLY_RUN.indexOf('# UNBLOCK STRANDED', start);
    expect(start).toBeGreaterThan(APPLY_RUN.indexOf('--target-receipt'));
    expect(end).toBeGreaterThan(start);
    expect(APPLY_RUN.indexOf('--drain-newer')).toBeGreaterThan(end);
    const script = APPLY_RUN.slice(start, end).replace(/\$\{\{.*?\}\}/g, '');
    const dir = mkdtempSync(resolve(tmpdir(), 'install-receipt-'));
    try {
      provideGnuDate(dir);
      for (const [receipt, special, expected] of [
        ['', false, 1],
        ['other', false, 1],
        [file, true, 1],
        [file, false, 0],
      ] as const) {
        writeFileSync(resolve(dir, 'installed'), receipt);
        const result = spawnSync(
          'bash',
          [
            '-c',
            `set -u
          recovery_args=(${special ? '--qualify-rake-report-history' : ''})
          node() { echo guarded; return 1; }
          tee() { command tee -a "$receipt_dir/log"; }
          ${script}
          exit "$code"`,
          ],
          {
            encoding: 'utf8',
            env: { PATH: `${dir}:${process.env.PATH}`, receipt_dir: dir, MIGRATION_FILE: file },
          }
        );
        expect(result.status, result.stderr).toBe(expected);
        expect(result.stdout).toContain(expected ? 'guarded' : 'ALREADY-APPLIED');
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('returns 0 and writes --target-receipt for an already-installed engine-DB target during a 3-hourly cutover deferral window even when older/newer engine-DB migrations are pending', async () => {
    const olderEngine = '20261229140000_older_engine_deferred.sql';
    const targetEngine = '20261229145200_treasury_selftest_monday_close_grace_window.sql';
    const newerEngine = '20261229151000_newer_engine_deferred.sql';
    const engineSql =
      'BEGIN;\nALTER TABLE public.tables ADD COLUMN IF NOT EXISTS c_test integer;\nCOMMIT;\n';
    const files: Record<string, string> = {
      [olderEngine]: engineSql,
      [targetEngine]: engineSql,
      [newerEngine]: engineSql,
    };
    const installed = [
      {
        version: '20261229145200',
        name: 'treasury_selftest_monday_close_grace_window',
        target_md5: createHash('md5').update(engineSql).digest('hex'),
      },
    ];
    expect(
      isAlreadyInstalledTarget(targetEngine, installed, (f: string) => files[f], Object.keys(files))
    ).toBe(true);
    // Also returns true when recorded via version/name without target_md5, and false on conflicting md5.
    expect(
      isAlreadyInstalledTarget(
        targetEngine,
        [{ version: '20261229145200', name: 'treasury_selftest_monday_close_grace_window' }],
        (f: string) => files[f],
        Object.keys(files)
      )
    ).toBe(true);
    expect(
      isAlreadyInstalledTarget(
        targetEngine,
        [
          {
            version: '20261229145200',
            name: 'treasury_selftest_monday_close_grace_window',
            target_md5: '0'.repeat(32),
          },
        ],
        (f: string) => files[f],
        Object.keys(files)
      )
    ).toBe(false);

    const dir = mkdtempSync(resolve(tmpdir(), 'already-installed-cutover-'));
    try {
      const receiptPath = resolve(dir, 'installed');
      const sent: string[] = [];
      const logs: string[] = [];
      const plan = pendingOlderFiles({
        target: targetEngine,
        files: Object.keys(files),
        readSql: (f: string) => files[f],
        installed,
      });
      // Older engine migration IS pending on main, and would exit 1 if sent during cutover hold.
      expect(plan.install).toEqual([olderEngine]);
      const code = await installOlderFirst({
        target: targetEngine,
        plan,
        installed,
        files: Object.keys(files),
        targetReceipt: receiptPath,
        readSql: (f: string) => files[f],
        send: (f: string) => {
          sent.push(f);
          return 1; // Simulate 3-hourly cutover deferral refusal
        },
        log: (m: string) => logs.push(m),
      });
      expect(code).toBe(0);
      expect(sent).toEqual([]);
      expect(readFileSync(receiptPath, 'utf8')).toBe(targetEngine);
      expect(logs.join('\n')).toContain('already recorded in schema_migrations');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('--drain-newer during a 3-hourly cutover deferral window drains eligible non-engine migrations while holding engine-DB migrations without exiting 1', async () => {
    const headInstalled = '20261202003520_head_fix.sql';
    const nonEngineNewer = '20261202013000_referral_bonus_copy.sql';
    const engineNewerPreDeferral = '20261202014000_engine_tables_alter.sql';
    const engineNewerInDeferral = '20261202045500_engine_in_deferral.sql';
    const nonEngineSql =
      'BEGIN;\nCREATE TABLE IF NOT EXISTS public.referral_bonus_notes (id uuid PRIMARY KEY);\nCOMMIT;\n';
    const engineSql =
      'BEGIN;\nALTER TABLE public.tables ADD COLUMN IF NOT EXISTS c_hold integer;\nCOMMIT;\n';
    const files: Record<string, string> = {
      [headInstalled]: nonEngineSql,
      [nonEngineNewer]: nonEngineSql,
      [engineNewerPreDeferral]: engineSql,
      [engineNewerInDeferral]: engineSql,
    };
    const plan = pendingNewerDrainFiles({
      target: headInstalled,
      files: Object.keys(files),
      readSql: (f: string) => files[f],
      installed: [{ version: '20261202003520', name: 'head_fix' }],
      nowMs: Date.parse('2026-12-02T17:40:00Z'), // 11:40 CST: inside 13:00 cycle cutover deferral window (started 16:30Z)
      cadence: 'three-hourly',
    });
    expect(plan.heldByFreeze).toBe(false);
    expect(plan.install).toEqual([nonEngineNewer]);
    expect(plan.heldByCutoverWindow).toEqual([engineNewerPreDeferral, engineNewerInDeferral]);

    const sent: string[] = [];
    const logs: string[] = [];
    const code = await drainNewerBlocked({
      target: headInstalled,
      plan,
      readSql: (f: string) => files[f],
      send: (f: string) => {
        sent.push(f);
        // Any engine-DB file sent during cutover hold would fail with exit 1.
        return f === nonEngineNewer ? 0 : 1;
      },
      log: (m: string) => logs.push(m),
    });
    expect(code).toBe(0);
    expect(sent).toEqual([nonEngineNewer]);
    expect(logs.join('\n')).toContain('holding 2 newer engine-DB migration(s)');
  });

  it('apply-merged-migration.yml checks schema_migrations at entry before queue/break waits and skips --drain-newer on ALREADY-APPLIED', () => {
    const entryCheck = APPLY_RUN.indexOf('application_name: "apply-entry-already-check"');
    const queueLoop = APPLY_RUN.indexOf('deadline=$(( $(date +%s) + 900 ))');
    expect(entryCheck).toBeGreaterThan(0);
    expect(entryCheck).toBeLessThan(queueLoop);
    expect(APPLY_RUN).toContain('[[ "${already_applied_target:-0}" != "1" ]]');
  });
});
