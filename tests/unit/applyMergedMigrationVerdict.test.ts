/**
 * The applier's verdict survives its own failure.
 *
 * scripts/ci/apply-recorded-migration.mjs is careful to separate three
 * outcomes - 0 APPLIED/ALREADY-APPLIED, 1 REFUSED, 3 UNKNOWN - because
 * "REFUSED, nothing was sent" and "UNKNOWN, something may have been sent"
 * call for opposite next moves (CLAUDE.md 10.86 rule 1).
 *
 * The workflow threw that away. GitHub runs `run:` under `bash -e`, and the
 * step opened with `set -uo pipefail`, which does NOT clear -e. So the moment
 * the node pipeline exited non-zero the step aborted - BEFORE
 * `echo "code=..." >> $GITHUB_OUTPUT` ran. `steps.apply.outputs.code` was
 * empty, and the summary's `*)` arm reported every refusal as
 * "UNEXPECTED exit " with no number and no cause.
 *
 * Measured: run 37091212017 (2026-10-03 02:51 UTC) was refused for the
 * :50-:03 break window - the applier said so in one clear sentence - and the
 * job summary called it UNEXPECTED. An agent reading that summary has been
 * told nothing, and the cheapest thing it can reach for next is a
 * re-dispatch, which section 2 rule 2 forbids.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { sliceStatement } from '../helpers/sourceWindow';

const workflow = readFileSync(
  resolve(__dirname, '../../.github/workflows/apply-merged-migration.yml'),
  'utf8'
);

const applyStep = (() => {
  const start = workflow.indexOf('      - name: Apply the migration');
  const end = workflow.indexOf('      - name: Say what happened');
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return workflow.slice(start, end);
})();

const summaryStep = workflow.slice(workflow.indexOf('      - name: Say what happened'));

describe('the apply step records its exit code before it can abort', () => {
  it('clears -e, so a non-zero applier does not skip the GITHUB_OUTPUT write', () => {
    // Without this the step dies on the pipeline and writes no code at all.
    expect(applyStep).toContain('set +e');
    expect(applyStep.indexOf('set +e')).toBeLessThan(
      applyStep.indexOf('node scripts/ci/apply-recorded-migration.mjs')
    );
  });

  it('captures PIPESTATUS, writes it, and exits with it', () => {
    const capture = applyStep.indexOf('code=${PIPESTATUS[0]}');
    const write = applyStep.indexOf('echo "code=$code" >> "$GITHUB_OUTPUT"');
    const exit = applyStep.indexOf('exit "$code"');
    expect(capture).toBeGreaterThan(-1);
    expect(write).toBeGreaterThan(capture);
    // The write happens BEFORE the step hands its failure to the job.
    expect(exit).toBeGreaterThan(write);
  });

  it('never re-arms -e between the pipeline and the write', () => {
    const pipeline = applyStep.indexOf('| tee /tmp/apply.log');
    const write = applyStep.indexOf('echo "code=$code" >> "$GITHUB_OUTPUT"');
    const between = applyStep.slice(pipeline, write);
    // `set -e` may be restored only after PIPESTATUS has been captured.
    expect(between).toContain('code=${PIPESTATUS[0]}');
    expect(between.indexOf('code=${PIPESTATUS[0]}')).toBeLessThan(
      between.includes('set -e') ? between.indexOf('set -e') : Number.MAX_SAFE_INTEGER
    );
  });
});

describe('the summary names all four things it can be looking at', () => {
  it('keeps the three outcomes the applier distinguishes', () => {
    expect(summaryStep).toMatch(/0\)\s*echo .*APPLIED/);
    expect(summaryStep).toMatch(/1\)\s*echo .*REFUSED/);
    expect(summaryStep).toMatch(/3\)\s*echo .*UNKNOWN/);
  });

  it('gives "no code was recorded" its own name instead of calling it unexpected', () => {
    // 10.86 rule 1 one level up: an absent verdict is not an odd exit status,
    // and it is certainly not a reason to re-dispatch.
    expect(summaryStep).toMatch(/""\)\s*echo .*COULD NOT TELL/);
    // The empty arm must come before the catch-all, or the catch-all eats it.
    const empty = summaryStep.indexOf('"") echo');
    const wildcard = summaryStep.indexOf('*) echo');
    expect(empty).toBeGreaterThan(-1);
    expect(wildcard).toBeGreaterThan(empty);
  });

  it('still fails the job unless the verdict is 0', () => {
    expect(summaryStep).toContain('test "$code" = "0"');
  });
});

describe('qualified migrations use the actual transaction envelope', () => {
  it.each([
    {
      filename: '20261006182937_a_retirement_cannot_erase_the_original_tournament_hand.sql',
      proofCount: 5,
    },
    {
      filename: '20261019172257_lightning_folds_share_state_custody_and_completed_envelopes_.sql',
      proofCount: 2,
    },
  ])(
    '$filename reaches credential preflight and refuses trailing proof bytes',
    ({ filename, proofCount }) => {
      const sql = readFileSync(resolve('supabase/migrations', filename), 'utf8');
      const proofs = sql.split('\n').filter((line) => line.startsWith('-- @live-proof:'));
      expect(proofs).toHaveLength(proofCount);
      const withoutProofs = sql
        .split('\n')
        .filter((line) => !line.startsWith('-- @live-proof:'))
        .join('\n');
      const directory = mkdtempSync(
        resolve(process.env.RUNNER_TEMP || process.cwd(), 'retirement-envelope-')
      );
      const applier = resolve('scripts/ci/apply-recorded-migration.mjs');
      const env = { ...process.env };
      delete env.DATABASE_URL;
      // The real applier is executed unchanged. Only its clock is fixed outside
      // the DDL window; no connection exists, so this cannot send database SQL.
      const entry = `const OriginalDate = Date; globalThis.Date = class extends OriginalDate { constructor(...args) { if (args.length) super(...args); else super('2026-10-06T20:10:00Z'); } }; process.argv = [process.execPath, ${JSON.stringify(applier)}, '--migration', ${JSON.stringify(filename)}, '--dry-run']; await import(${JSON.stringify('file://' + applier)});`;
      try {
        mkdirSync(resolve(directory, 'supabase/migrations'), { recursive: true });
        const run = (bytes: string) => {
          writeFileSync(resolve(directory, 'supabase/migrations', filename), bytes);
          return spawnSync(process.execPath, ['--input-type=module', '--eval', entry], {
            cwd: directory,
            env,
            encoding: 'utf8',
            timeout: 5000,
          });
        };
        const refused = run(withoutProofs.trimEnd() + '\n\n' + proofs.join('\n') + '\n');
        expect(refused.error).toBeUndefined();
        expect(refused.status).toBe(1);
        expect(refused.stderr).toContain('does not open with BEGIN; and close with COMMIT;');
        const accepted = run(sql);
        expect(accepted.error).toBeUndefined();
        expect(accepted.status).toBe(3);
        expect(accepted.stderr).toContain('UNKNOWN: DATABASE_URL is not set');
        expect(accepted.stderr).not.toContain('REFUSED');
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    }
  );
});

describe.each([
  {
    recording: '20261115001336_the_mystery_seed_hands_the_sealed_ladder_a_whole_cent_pool.sql',
    refusal: 'does not open with BEGIN; and close with COMMIT;',
  },
  {
    // December 28: its own 30 s limit was read before the history was.
    recording: '20261227183614_growth_referral_attribution_and_city.sql',
    refusal: "sets statement_timeout = '30s'",
  },
])('a verified recording answers from the history: $recording', ({ recording, refusal }) => {
  // 2026-11-15: 20261115001336 is the byte-exact SQL production ran (no
  // BEGIN/COMMIT), recorded in scripts/ci/recorded-migrations.manifest.json.
  // PR #10913 modified the file, the dispatcher sent it on the stated contract
  // that an installed version answers ALREADY-APPLIED, and the applier refused
  // it for its shape before it ever read schema_migrations.
  const applier = resolve('scripts/ci/apply-recorded-migration.mjs');
  const entry = `const OriginalDate = Date; globalThis.Date = class extends OriginalDate { constructor(...args) { if (args.length) super(...args); else super('2026-11-15T04:20:00Z'); } }; process.argv = [process.execPath, ${JSON.stringify(applier)}, '--migration', ${JSON.stringify(recording)}, '--dry-run']; await import(${JSON.stringify('file://' + applier)});`;
  const run = (bytes: string, manifest: boolean) => {
    const directory = mkdtempSync(
      resolve(process.env.RUNNER_TEMP || process.cwd(), 'recording-shape-')
    );
    try {
      mkdirSync(resolve(directory, 'supabase/migrations'), { recursive: true });
      mkdirSync(resolve(directory, 'scripts/ci'), { recursive: true });
      writeFileSync(resolve(directory, 'supabase/migrations', recording), bytes);
      if (manifest)
        writeFileSync(
          resolve(directory, 'scripts/ci/recorded-migrations.manifest.json'),
          readFileSync(resolve('scripts/ci/recorded-migrations.manifest.json'))
        );
      const env = { ...process.env };
      delete env.DATABASE_URL;
      // No connection exists, so nothing can be sent; the verdict before the
      // connection is what is under test.
      return spawnSync(process.execPath, ['--input-type=module', '--eval', entry], {
        cwd: directory,
        env,
        encoding: 'utf8',
        timeout: 5000,
      });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  };
  const exact = readFileSync(resolve('supabase/migrations', recording), 'utf8');

  it('a byte-exact recording goes on to read the history instead of being refused', () => {
    const result = run(exact, true);
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(3);
    expect(result.stderr).toContain('UNKNOWN: DATABASE_URL is not set');
    expect(result.stderr).not.toContain('REFUSED');
  });

  it('the same bytes without their manifest row are refused for their text', () => {
    const result = run(exact, false);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(refusal);
  });

  it('an edited recording is new work and is refused for its text', () => {
    const result = run('-- edited\n' + exact, true);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(refusal);
  });

  it('every rule about the text goes through the one door that waits', () => {
    const src = readFileSync(applier, 'utf8');
    for (const reason of ['shape.reason', "risks.join('\\n')", "forced.join('\\n')"]) {
      expect(src).toContain(`refuseText(${reason})`);
      expect(src).not.toContain(`refused(${reason})`);
    }
  });

  it('a recording production does not hold is refused after the history read', () => {
    const src = readFileSync(applier, 'utf8');
    const read = src.indexOf('already = rowsForFile(');
    const deferred = src.indexOf('if (deferredRefusal && already.length === 0)');
    expect(read).toBeGreaterThan(-1);
    expect(deferred).toBeGreaterThan(read);
    expect(sliceStatement(src, 'if (deferredRefusal && already.length === 0)')).toContain(
      'refused(deferredRefusal)'
    );
  });
});

describe('the repository_dispatch door carries only a file name and dry_run', () => {
  it('is reachable without the Actions scope, for exactly one event type', () => {
    expect(workflow).toMatch(/^ {2}repository_dispatch:\n {4}types: \[apply-merged-migration\]$/m);
    expect(workflow).not.toContain('schedule:');
  });

  it('never reads a recovery or emergency option from the payload', () => {
    const payloadReads = workflow.match(/client_payload\.[a-z_]+/g) ?? [];
    expect(new Set(payloadReads)).toEqual(
      new Set([
        'client_payload.migration',
        'client_payload.dry_run',
        // The intent key, read only for the run-name that makes a job-token
        // dispatch one-time (scripts/ci/dispatch-intent.mjs reads the rest
        // from the event file itself).
        'client_payload.intent_nonce',
      ])
    );
  });

  it('never interpolates the payload into a script body', () => {
    for (const run of workflow.split(/\n\s+run: \|\n/).slice(1)) {
      const body = run.split(/\n {6}- /)[0];
      expect(body).not.toContain('client_payload.migration');
    }
  });
});
