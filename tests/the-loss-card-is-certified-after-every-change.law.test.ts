/**
 * LAW - THE LOSS CARD IS CERTIFIED LIVE AFTER EVERY CHANGE TO ITS PATH (2026-12-30)
 *
 * A losing Sit & Go player was sent to the lobby with no result card and no
 * Play Again. The live certificate that would have caught it ran only when
 * somebody started it, and only in Chromium. It now runs by itself after a
 * publish that changed the path, in Chromium and in WebKit as an iPhone.
 */
import { readFileSync } from 'node:fs';
import { devices } from '@playwright/test';
import ts from 'typescript';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import {
  CERTIFIER,
  HOST,
  NEXT_GAME,
  changesOnPath,
  decide,
  lossCardPath,
  readVerdict,
  relativeImports,
  sourceTree,
  // @ts-expect-error untyped CI module
} from '../scripts/ci/loss-card-certification-scope.mjs';
// @ts-expect-error untyped CI module
import { certificationBrowser, CERT_BROWSERS } from '../scripts/ci/certify-heads-up-rematch.mjs';
import {
  certificateConclusion,
  UNKNOWN_STEP,
  // @ts-expect-error untyped CI module
} from '../scripts/ci/certification-failure-streak.mjs';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const tree = sourceTree(process.cwd());
const path = lossCardPath(tree) as { files: Set<string>; functions: Set<string> };
const wf = parse(readFileSync('.github/workflows/heads-up-rematch-certification.yml', 'utf8'));

describe('the path is read from the source', () => {
  it('covers every module the result host and the next-game finder load, by the compiler', () => {
    for (const root of [HOST, NEXT_GAME]) {
      const text = readFileSync(root, 'utf8');
      const runtime = ts.transpileModule(text, {
        fileName: root,
        compilerOptions: { target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.Preserve },
      }).outputText;
      const loaded = ts.preProcessFile(runtime, true, true).importedFiles.map((f) => f.fileName);
      const relative = loaded.filter((name) => name.startsWith('.'));
      expect(relative.length).toBeGreaterThan(2);
      for (const spec of relative) {
        const file = tree.resolve(root, spec);
        expect(file, `${root} loads ${spec}`).toBeTruthy();
        expect(path.files, `${root} loads ${spec}`).toContain(file);
      }
    }
  });

  it('covers the card, its host, the pending result, the rematch and every table exit', () => {
    for (const file of [
      HOST,
      'src/components/tournament/TournamentRankingCard.tsx',
      'src/components/tournament/TournamentRankingCard.css',
      'src/services/pendingSessionSummary.ts',
      'src/services/headsUpRematch.ts',
      'src/services/headsUpRematchView.ts',
      NEXT_GAME,
      'src/pages/TablePage.tsx',
      'src/services/tournamentSeatExitReport.ts',
      CERTIFIER,
    ])
      expect(path.files).toContain(file);
    expect([...path.functions].sort()).toEqual(
      expect.arrayContaining(['ca_heads_up_rematch_respond', 'ca_heads_up_rematch_state'])
    );
  });

  it('reads static, lazy and side-effect imports, and neither types nor comments', () => {
    expect(
      relativeImports(
        [
          "import { a } from './a';",
          "const b = lazy(() => import('../b'));",
          "import './c.css';",
          "import type { D } from './d';",
          "/* import './e'; */",
          "// import './f';",
          "import React from 'react';",
        ].join('\n')
      )
    ).toEqual(['./a', '../b', './c.css']);
  });

  it('refuses a path it cannot follow instead of leaving the file out', () => {
    expect(() =>
      lossCardPath({
        read: () => "import x from './gone'; q.rpc('f', {})",
        resolve: () => null,
        list: () => [],
      })
    ).toThrow('was not found');
  });

  it('counts a migration only when it names a function the host calls', () => {
    const sql: Record<string, string | null> = {
      'supabase/migrations/1_rematch.sql': 'CREATE FUNCTION public.ca_heads_up_rematch_respond()',
      'supabase/migrations/2_other.sql': 'CREATE FUNCTION public.other()',
      'supabase/migrations/3_deleted.sql': null,
    };
    expect(
      changesOnPath([...Object.keys(sql), HOST, 'docs/x.md'], path, (file: string) => sql[file])
    ).toEqual(['supabase/migrations/1_rematch.sql', HOST]);
  });
});

describe('one certificate per qualifying publish', () => {
  const now = Date.parse('2026-12-30T23:00:00Z');
  const at = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
  const run = (last: unknown, touched: string[] | null, target = B) =>
    decide({ last, target, touched, now }).run;

  it('runs when the path changed since the last verdict, and not again for that release', () => {
    expect(run(null, [])).toBe(true);
    expect(run({ client_sha: A, result: 'pass', at: at(5) }, [HOST])).toBe(true);
    expect(run({ client_sha: A, result: 'pass', at: at(5) }, [])).toBe(false);
    expect(run({ client_sha: B, result: 'pass', at: at(5) }, [])).toBe(false);
  });

  it('repeats a failure at most hourly, so a standing defect reaches the inbox', () => {
    expect(run({ client_sha: A, result: 'fail', at: at(59) }, [])).toBe(false);
    expect(run({ client_sha: A, result: 'fail', at: at(60) }, [])).toBe(true);
    expect(run({ client_sha: A, result: 'fail', at: at(1) }, [HOST])).toBe(true);
  });

  it('never reads an unreadable history as nothing to do', () => {
    expect(run({ client_sha: A, result: 'pass', at: at(5) }, null)).toBe(true);
    expect(() =>
      readVerdict(JSON.stringify({ client_sha: A, result: 'unknown', at: at(1) }))
    ).toThrow();
    expect(() => readVerdict('{}')).toThrow();
  });

  it('is started by the publish listener or a person, and queues only behind itself', () => {
    expect(wf.on).toEqual({
      workflow_dispatch: null,
      repository_dispatch: { types: ['run-loss-card-certification'] },
    });
    expect(wf.concurrency).toEqual({
      group:
        "heads-up-rematch-certification${{ github.event_name == 'workflow_dispatch' && '-by-hand' || '' }}",
      'cancel-in-progress': false,
    });
    expect(String(wf.jobs.certify.if)).toContain("needs.qualify.outputs.run == 'true'");
    expect(wf.jobs.qualify).not.toHaveProperty('environment');
    expect(JSON.stringify(wf.jobs.qualify)).not.toContain('secrets.');
  });
});

describe('both browsers', () => {
  it('plays the whole certificate in Chromium and in WebKit as a touched iPhone', () => {
    expect(Object.keys(CERT_BROWSERS)).toEqual(['chromium', 'iphone']);
    const iphone = certificationBrowser('iphone');
    expect(iphone.engine).toBe('webkit');
    expect(iphone.context(devices)).toMatchObject({ isMobile: true, hasTouch: true });
    expect(iphone.context(devices).userAgent).toMatch(/iPhone.*Safari/);
    expect(certificationBrowser(undefined).engine).toBe('chromium');
    expect(() => certificationBrowser('safari')).toThrow('Unknown');
    const steps = wf.jobs.certify.steps as Array<Record<string, any>>;
    const runs = steps.filter((step) => step.run === `node ${CERTIFIER}`);
    expect(runs.map((step) => step.env.CERT_BROWSER)).toEqual(['chromium', 'iphone']);
    // A Chromium failure never hides what an iPhone does.
    expect(runs[1].if).toContain('!cancelled()');
    expect(JSON.stringify(runs)).not.toContain('continue-on-error');
    expect(steps.some((step) => /playwright install .*chromium webkit/.test(step.run || ''))).toBe(
      true
    );
  });

  it('passes only when both passed, and keeps no verdict when it could not test', () => {
    const steps = wf.jobs.certify.steps as Array<Record<string, any>>;
    const verdict = steps.find((step) => step.id === 'verdict')!;
    expect(verdict.env.RESULT).toBe(
      "${{ steps.chromium.outputs.conclusion == 'pass' && steps.iphone.outputs.conclusion == 'pass' && 'pass' || 'fail' }}"
    );
    expect(verdict.if).toContain("steps.unknown.outcome != 'success'");
    expect(steps.find((step) => step.id === 'unknown')!.name).toBe(UNKNOWN_STEP);
    expect(String(wf.jobs['certification-verdict'].if)).toContain(
      "needs.certify.outputs.unknown != 'true'"
    );
  });

  it('a green run that certified nothing neither breaks nor extends a failing streak', () => {
    const job = (steps: unknown[]) => ({
      jobs: [{ name: 'certify', conclusion: 'success', steps }],
    });
    expect(
      certificateConclusion(job([{ name: UNKNOWN_STEP, conclusion: 'success' }]), 'certify')
    ).toBeNull();
    expect(
      certificateConclusion(job([{ name: UNKNOWN_STEP, conclusion: 'skipped' }]), 'certify')
    ).toBe('success');
  });
});
