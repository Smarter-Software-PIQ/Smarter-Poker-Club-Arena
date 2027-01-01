/**
 * AN ORDINARY MIGRATION APPLIES, PROBES AND PROVES ON PRODUCTION'S SCHEMA
 * BEFORE IT MERGES, AND A LIGHTNING PRIME-TIME EVENING IS PLAYED (2026-12-18).
 *
 * #13646 (20261218031113) was proven while the ruled Lightning games converted
 * at five players; #13648 (reissued as 20261218102917) installed thirteen
 * minutes later and moved the conversion line to eighteen, so the owner's
 * prime-time ruling could not be met. #13672's three fixes each failed CI only
 * after push. The job "Ordinary migrations apply, probe and prove on
 * production's schema" installs main's queue and then the pull request's
 * ordinary migrations on a copy of production's schema, asks each file's
 * `-- @live-proof:`, and plays the evening for every ruled game. The native
 * halves are scripts/ci/test-ordinary-migration-proofs.sh (fixture database)
 * and the evening itself on the copy; this pins the wiring.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import {
  judgeProofs,
  normalizeProof,
  pinsDefinitionText,
  planOrdinary,
  proofSQL,
  readsRows,
  topLevelConjuncts,
} from '../scripts/ci/ordinary-migration-proofs.mjs';
import {
  PRIME_TIME_PATHS,
  eveningSQL,
  touchesPrimeTime,
} from '../scripts/ci/lightning-prime-time-evening.mjs';

const ROOT = resolve(__dirname, '..');
const read = (p: string) => readFileSync(resolve(ROOT, p), 'utf8');
const JOB = "Ordinary migrations apply, probe and prove on production's schema";
const ORD = (proof = '') =>
  `${proof ? `-- @live-proof: ${proof}\n` : ''}BEGIN;\nSELECT 1;\nCOMMIT;\n`;

describe('the ordinary queue is installed in production order', () => {
  it("main's pending files first, then the pull request's, each by version", () => {
    const now = Date.UTC(2026, 11, 18, 18, 0, 0);
    const files = [
      { name: '20261218100000_pr_older_stamp.sql', sql: ORD() },
      { name: '20261218110000_main_pending.sql', sql: ORD() },
      { name: '20261218090000_installed.sql', sql: ORD() },
      { name: '20261218120000_pr_newer.sql', sql: ORD() },
      { name: '20261218130000_window.sql', sql: `-- @install-window: daily-maintenance\n${ORD()}` },
    ];
    const plan = planOrdinary(
      files,
      new Set(['20261218090000']),
      new Set(['20261218120000_pr_newer.sql', '20261218100000_pr_older_stamp.sql']),
      { now }
    );
    expect(plan.prerequisites).toEqual(['20261218110000_main_pending.sql']);
    expect(plan.changed).toEqual([
      '20261218100000_pr_older_stamp.sql',
      '20261218120000_pr_newer.sql',
    ]);
  });
});

describe('a live proof is judged conjunct by conjunct', () => {
  it('splits at top-level AND only', () => {
    expect(
      topLevelConjuncts(
        "to_regclass('a AND b') IS NOT NULL AND x BETWEEN 1 AND 2 AND (a and b) AND md5($q$ and $q$) = 'z'"
      )
    ).toEqual([
      "to_regclass('a AND b') IS NOT NULL",
      'x BETWEEN 1 AND 2',
      '(a and b)',
      "md5($q$ and $q$) = 'z'",
    ]);
  });

  it('knows a read of rows from a catalog question', () => {
    expect(
      readsRows('(SELECT count(*) FROM public.cash_lightning_prime_time WHERE enabled) = 2')
    ).toBe(true);
    expect(
      readsRows('NOT EXISTS (SELECT 1 FROM public.cash_games g JOIN public.tables t ON true)')
    ).toBe(true);
    expect(
      readsRows('EXISTS (SELECT 1 FROM pg_proc p JOIN pg_catalog.pg_namespace n ON true)')
    ).toBe(false);
    expect(readsRows("EXISTS (SELECT 1 FROM jsonb_array_elements('[]'::jsonb))")).toBe(false);
    expect(
      readsRows("position('FROM public.x' IN pg_get_functiondef('public.f()'::regprocedure)) > 0")
    ).toBe(false);
  });

  it('a false catalog conjunct fails; a false or NULL row read is not judged; a raise fails', () => {
    const proof =
      "md5(pg_get_functiondef('public.f()'::regprocedure)) = 'x' AND (SELECT count(*) FROM public.t) = 2";
    const line = (k: number, v: string, rows: boolean, text: string) =>
      `NOTICE:  ca-proof\t0\t${k}\t${v}\t${rows ? 't' : 'f'}\t${text}`;
    const rowsOnly = [
      line(0, 'f', true, proof),
      line(1, 't', false, 'md5'),
      line(2, 'f', true, 'count'),
    ].join('\n');
    expect(judgeProofs([proof], rowsOnly).verdict).toBe('pass');
    expect(judgeProofs([proof], rowsOnly).notJudged).toHaveLength(1);
    const catalog = [
      line(0, 'f', true, proof),
      line(1, 'f', false, 'md5'),
      line(2, 't', true, 'count'),
    ].join('\n');
    expect(judgeProofs([proof], catalog).verdict).toBe('fail');
    const nullRead = [
      line(0, 'null', false, 'p'),
      line(1, 't', false, 'md5'),
      line(2, 'null', false, 'f()'),
    ].join('\n');
    expect(judgeProofs([proof], nullRead).verdict).toBe('pass');
    const raised = [line(0, 'error: function public.f() does not exist', true, proof)].join('\n');
    expect(judgeProofs(['public.f() = 1'], raised).verdict).toBe('fail');
    expect(judgeProofs([proof], '').verdict).toBe('fail');
    expect(judgeProofs([], '').verdict).toBe('none');
  });

  it('a SELECT-statement proof is one expression, and a replaced pin is not behaviour', () => {
    expect(normalizeProof('SELECT a = 1 AND b;;')).toBe('(SELECT a = 1 AND b)');
    // #13683's line: "SELECT md5(...) = '...' AND ...; -- post-images over ..."
    expect(normalizeProof("SELECT md5(x) = 'a' AND y; -- over production's pin")).toBe(
      "(SELECT md5(x) = 'a' AND y)"
    );
    expect(normalizeProof("SELECT md5(x) = 'a;b--c' AND y; -- post-images")).toBe(
      "(SELECT md5(x) = 'a;b--c' AND y)"
    );
    expect(topLevelConjuncts(normalizeProof('SELECT a = 1 AND b;'))).toHaveLength(1);
    expect(normalizeProof("to_regclass('t') IS NOT NULL")).toBe("to_regclass('t') IS NOT NULL");
    expect(pinsDefinitionText("md5(pg_get_functiondef('public.f()'::regprocedure)) = 'x'")).toBe(
      true
    );
    expect(pinsDefinitionText('public.f() = 5')).toBe(false);
    const pin = "md5(pg_get_functiondef('public.f()'::regprocedure)) = 'x'";
    const pinFalse = `NOTICE:  ca-proof\t0\t0\tf\tf\t${pin}`;
    expect(judgeProofs([pin], pinFalse).behaviour).toEqual([]);
    const behaviourFalse = 'NOTICE:  ca-proof\t0\t0\tf\tf\tpublic.f() = 5';
    expect(judgeProofs(['public.f() = 5'], behaviourFalse).behaviour).toHaveLength(1);
  });

  it('every conjunct is asked read-only, inside its own exception block', () => {
    const sql = proofSQL('20261218000000_x.sql', [
      "to_regclass('public.t') IS NOT NULL AND public.f() = 1",
    ]);
    expect(sql).toContain('BEGIN READ ONLY;');
    expect(sql).toContain('ROLLBACK;');
    expect(sql.match(/EXCEPTION WHEN OTHERS THEN/g)).toHaveLength(3);
  });
});

describe('the job is wired, trusted and required', () => {
  const wf = parse(read('.github/workflows/window-migrations-install-before-merge.yml')) as Record<
    string,
    any
  >;
  const job = wf.jobs.ordinary;
  const text = JSON.stringify(job);

  it('runs with no environment and no secret, and an unreadable capture is UNKNOWN', () => {
    expect(job.name).toBe(JOB);
    expect(job.environment).toBeUndefined();
    expect(text).not.toContain('secrets.');
    expect(job.permissions).toEqual({ contents: 'read' });
    // full-ledger since 2026-12-26: this required check reads that job's answer in its last step.
    expect(job.needs).toEqual(['scope', 'capture', 'full-ledger']);
    expect(job.if).toBe(
      "always() && (needs.scope.result != 'success' || needs.scope.outputs.rehearse != 'false') && (github.event_name != 'workflow_run' || startsWith(github.event.workflow_run.head_branch, 'gh-readonly-queue/main/'))"
    );
    expect(text).toContain("needs.capture.result != 'success'");
    const checkout = job.steps.find((s: any) =>
      String(s.uses ?? '').startsWith('actions/checkout')
    );
    expect(checkout.with.ref).toBe('${{ github.event.repository.default_branch }}');
  });

  it("restores production's schema with its reference rows, proves the queue, then plays the evening", () => {
    const runs = job.steps.map((s: any) => String(s.run ?? ''));
    const restore = runs.findIndex((r: string) => r.includes('restore-schema-for-rehearsal.sh'));
    const prove = runs.findIndex((r: string) => r.includes('rehearse-ordinary-migrations.sh'));
    const evening = runs.findIndex((r: string) =>
      r.includes('rehearse-lightning-prime-time-evening.sh')
    );
    expect(runs[restore]).toContain('reference-rows.json');
    expect(restore).toBeGreaterThan(-1);
    expect(prove).toBeGreaterThan(restore);
    expect(evening).toBeGreaterThan(prove);
    expect(job.steps[prove].env.INSTALL_WINDOW_QUEUE_FOR_EVENING).toBe('1');
    expect(job.steps[evening].env.ROWS).toContain('lightning-prime-time-rows.json');
    // The evening writes fixture rows with session_replication_role: superuser only.
    expect(job.steps[evening].env.REHEARSAL_ADMIN_PSQL).toContain('supabase_admin');
  });

  it('the capture reads the prime-time rows read-only and never a creator or a player', () => {
    const capture = JSON.stringify(wf.jobs.capture);
    expect(capture).toContain('scripts/ci/sql/lightning-prime-time-rows.sql');
    expect(capture).toContain('lightning-prime-time-rows.json');
    expect(capture).toContain('default_transaction_read_only=on');
    const q = read('scripts/ci/sql/lightning-prime-time-rows.sql').replace(/--.*$/gm, '');
    for (const col of ['created_by', 'closed_by', 'user_id', 'player_id', 'balance'])
      expect(q).not.toContain(col);
  });

  it('is declared a required check, pinned to GitHub Actions', () => {
    expect(read('scripts/ci/apply-main-ruleset.mjs')).toContain(
      `{ context: "${JOB}", integration_id: 15368 }`
    );
  });

  it('the native regression runs where the window route is qualified', () => {
    const native = read('.github/workflows/maintenance-window-migrations.yml');
    expect(native).toContain('bash scripts/ci/test-ordinary-migration-proofs.sh');
    expect(native).toContain("'scripts/ci/fixtures/ordinary-migration-proofs/**'");
    const t = read('scripts/ci/test-ordinary-migration-proofs.sh');
    expect(t).toContain('20991231200006_ord_proof_second_undoes_the_first.sql');
    expect(t).toContain('the #13646 / #13648 shape');
    expect(t).toContain('20991231200008_ord_proof_rewrites_the_pinned_body.sql');
  });
});

describe('the Lightning prime-time evening', () => {
  const sql = read('scripts/ci/sql/lightning-prime-time-evening.sql');

  it('names every function it reads in PRIME_TIME_PATHS', () => {
    const called = new Set([...sql.matchAll(/public\.(fn_[a-z0-9_]+)\s*\(/g)].map((m) => m[1]));
    expect(called.size).toBeGreaterThan(8);
    for (const fn of called)
      expect(
        PRIME_TIME_PATHS.some((p: string) => fn.startsWith(p)),
        fn
      ).toBe(true);
  });

  it('plays every step the ruling needs', () => {
    for (const step of [
      '(empty floor)',
      '(ramp)',
      "'would turn on (no person present)'",
      "'needs a ring'",
      "'feeder admissible'",
      "'pool full'",
      "'floor check ok'",
      '(after the window)',
      "'ON line'",
    ])
      expect(sql.includes(step), step).toBe(true);
    expect(sql).toContain('r.target_players + v_ring');
    expect(sql).toContain('EXCEPTION WHEN check_violation');
  });

  it('writes a chip store only in origin mode, under its ALWAYS guards (2026-12-18)', () => {
    // The first real run (draft rehearsal 50365293046) was refused by
    // fn_ca_refuse_replica_money_write: "REFUSED: INSERT on public.table_seats
    // under session_replication_role = replica". The rehearsal image is a
    // hosted cluster (cluster_name main); a local initdb cluster is not, so the
    // local proof had passed. Every table_seats write is wrapped in origin mode.
    const lines = sql.split('\n');
    const writes = lines
      .map((l, i) => [l, i] as const)
      .filter(([l]) => /\b(INSERT INTO|DELETE FROM|UPDATE)\s+public\.table_seats\b/.test(l));
    expect(writes.length).toBeGreaterThan(1);
    for (const [, i] of writes)
      expect(lines[i - 1], lines[i]).toContain('pg_temp.pte_origin(true)');
    expect(sql).toContain("tg.tgenabled = 'O'");
    expect(sql).not.toMatch(/DISABLE TRIGGER (ALL|USER)/);
  });

  it('is gated on the migrations that broke prime time', () => {
    expect(
      touchesPrimeTime(
        read('supabase/migrations/20261218031113_lightning_prime_time_and_no_lightning_bombs.sql')
      )
    ).toBe(true);
    expect(
      touchesPrimeTime(
        read(
          'supabase/migrations/20261218102917_lightning_crowd_switch_reissued_under_its_own_version.sql'
        )
      )
    ).toBe(true);
    expect(touchesPrimeTime('ALTER TABLE public.cash_games ADD CONSTRAINT x CHECK (true);')).toBe(
      true
    );
    expect(
      touchesPrimeTime(
        'CREATE FUNCTION public.fn_unrelated() RETURNS int LANGUAGE sql AS $$SELECT 1$$;'
      )
    ).toBe(false);
  });

  it('refuses to pass with no captured rows and rolls everything back', () => {
    expect(() => eveningSQL({} as any)).toThrow();
    const script = eveningSQL({ prime_time: [], games: [] });
    expect(script.trimEnd().endsWith('ROLLBACK;')).toBe(true);
    expect(sql).toContain('the evening is UNKNOWN, not passed');
    const sh = read('scripts/ci/rehearse-lightning-prime-time-evening.sh');
    expect(sh).toContain('touches');
    expect(sh).toContain('exit 1');
  });
});
