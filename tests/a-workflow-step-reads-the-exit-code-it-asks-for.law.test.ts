import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * A STEP READS THE EXIT CODE IT ASKS FOR (2026-12-25).
 *
 * GitHub runs a step as `bash -e`. A command that answers with its exit code
 * (recheck-superseded-failures.mjs: 3 = only the release changed) ends such a
 * step on the spot, so a following `if [ $? -eq 3 ]` is never reached. The Club
 * Data certificate went red on that non-verdict (run 51732705904). A step that
 * reads `$?` either turns errexit off first or takes the code with `|| x=$?`.
 */
const DIR = join(process.cwd(), '.github/workflows');

/** `run:` blocks of a workflow, each with the line number of its first line. */
export function runBlocks(text: string): { at: number; lines: string[] }[] {
  const lines = text.split('\n');
  const blocks: { at: number; lines: string[] }[] = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^(\s*)(?:- )?run: \|/.exec(lines[i]!);
    if (!m) continue;
    const body: string[] = [];
    let j = i + 1;
    for (; j < lines.length; j++) {
      const line = lines[j]!;
      if (line.trim() && line.length - line.trimStart().length <= m[1]!.length) break;
      body.push(line);
    }
    blocks.push({ at: i + 2, lines: body });
    i = j - 1;
  }
  return blocks;
}

/** Lines that test `$?` of an earlier bare command while errexit is on. */
export function unreachableExitReads(block: { at: number; lines: string[] }): number[] {
  let errexit = true;
  const bad: number[] = [];
  block.lines.forEach((line, i) => {
    const code = line.replace(/(^|\s)#.*$/, '').trim();
    if (/^set \+[a-z]*e/.test(code)) errexit = false;
    else if (/^set -[a-z]*e/.test(code)) errexit = true;
    // Only the condition: `if x; then y; return $?; fi` reads y's own code.
    const condition = code.split(/;\s*(?:then|do)\b/)[0]!;
    if (errexit && /^(?:if |elif |\[|test |case ).*\$\?/.test(condition)) bad.push(block.at + i);
  });
  return bad;
}

describe('a workflow step reads the exit code it asks for', () => {
  it('sees the defect it was written for', () => {
    const broken = runBlocks(
      '      - run: |\n          node check.mjs\n          if [ $? -eq 3 ]; then\n'
    );
    expect(unreachableExitReads(broken[0]!)).toEqual([3]);
    const off = runBlocks(
      '      - run: |\n          set +e\n          node check.mjs\n          if [ $? -eq 3 ]; then\n'
    );
    expect(unreachableExitReads(off[0]!)).toEqual([]);
    const own = runBlocks('      - run: |\n          if [ -x x ]; then x; return $?; fi\n');
    expect(unreachableExitReads(own[0]!)).toEqual([]);
  });

  it('holds in every workflow', () => {
    const bad = readdirSync(DIR)
      .filter((name) => /\.ya?ml$/.test(name))
      .flatMap((name) =>
        runBlocks(readFileSync(join(DIR, name), 'utf8')).flatMap((block) =>
          unreachableExitReads(block).map((line) => `${name}:${line}`)
        )
      );
    expect(bad).toEqual([]);
  });
});

describe('a suite that reached no verdict is not failed by its own coverage contract', () => {
  const workflow = readFileSync(join(DIR, 'post-deploy-e2e.yml'), 'utf8');
  it('reads the non-verdict files before the lobby coverage contract', () => {
    const at = workflow.indexOf(
      'node scripts/ci/lobby-certificate-coverage.mjs e2e-report/lobby.json'
    );
    const guard = workflow.lastIndexOf(
      "grep -qxs 'lobby.json' e2e-report/superseded-non-verdicts.txt",
      at
    );
    expect(guard).toBeGreaterThan(0);
    expect(at - guard).toBeLessThan(500);
  });
  it('names every exit code that can turn the client job red', () => {
    const summary = workflow.split('\n').find((l) => l.includes('echo "stats exit=$stats_rc'))!;
    const start = workflow.indexOf('run_suite customization-realtime.json');
    const block = workflow.slice(start, workflow.indexOf(summary));
    const codes = [...block.matchAll(/\] && rc=\$(\w+_rc)/g)].map((m) => m[1]!);
    expect(codes.length).toBeGreaterThan(8);
    expect([...new Set(codes)].filter((c) => !summary.includes(`$${c}`))).toEqual([]);
  });
});
