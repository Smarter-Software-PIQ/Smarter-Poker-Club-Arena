/**
 * LAW: a grade or guard replay records which opponent memory it decided from (replayaudit24, 2026-12-21).
 *
 * Until that date every memory-on replay gave every Horse one pooled memory of all people hands (median 47 hands on a
 * person) while a live Horse decides from its own view (median 4), and no verdict said which memory it rested on, so
 * nobody could tell which grades had to be read again. Record:
 * docs/horse-root-causes.d/a-grade-did-not-say-which-memory-it-replayed.md.
 *   A  a replay with history decides from the per-Horse view unless the pooled memory is asked for by name, and refuses
 *      to run without the engine's boot instants (a view that never restarts is no live Horse's)
 *   B  the scorer's Replay row names the memory, read from the harness's own header, never assumed
 *   C  every Replay row of an option authority file names it; the rows written before are a closed list that only shrinks
 *   D  both replay entry points choose their memory through that one function and write the arm into their header
 */
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  parseReplayBarRows,
  parseReplayFile,
  replayBarRows,
} from '../benchmark/AuditedDecisionReplay.js';
import {
  REPLAY_MEMORY_ARMS,
  replayMemoryArmFor,
  replayMemoryArmStatement,
} from '../benchmark/ReplayMemoryArm.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const DIR = join(ROOT, 'docs', 'horse-option-authority.d');
const UNSTATED: Record<string, number> = JSON.parse(
  readFileSync(join(ROOT, 'docs', 'horse-option-replay-memory-unstated.json'), 'utf8')
).unstated;

/** Run rows of one authority file that do not name a memory arm. */
export const unstatedRows = (text: string): number =>
  parseReplayBarRows(text).rows.filter(
    (r) => r.state === 'RUN' && !(REPLAY_MEMORY_ARMS as readonly string[]).includes(r.fields.memory)
  ).length;

describe('LAW: every grade and guard replay names the opponent memory it decided from', () => {
  it('A: the per-Horse view is the default, the pooled memory is asked for by name, no boots is refused', () => {
    const ask = { history: true, pooled: false, boots: true };
    expect(replayMemoryArmFor(ask)).toBe('per-horse');
    expect(() => replayMemoryArmFor({ ...ask, boots: false })).toThrow(
      /restarts at every engine boot/
    );
    expect(replayMemoryArmFor({ ...ask, pooled: true, boots: false })).toBe('pooled');
    expect(replayMemoryArmFor({ history: false, pooled: false, boots: false })).toBe('off');
    expect(() => replayMemoryArmFor({ history: false, pooled: true, boots: false })).toThrow();
    for (const arm of REPLAY_MEMORY_ARMS)
      expect(replayMemoryArmStatement(arm).toLowerCase()).toContain(`memory arm ${arm}`);
  });

  it('B: the scorer row carries the arm the harness header states, and says unrecorded when it states none', () => {
    const line = JSON.stringify({ meta: { arms: {}, memory: { on: true, arm: 'per-horse' } } });
    expect(parseReplayFile(line).meta.memoryArm).toBe('per-horse');
    expect(
      parseReplayFile(JSON.stringify({ meta: { arms: {}, memoryArm: 'pooled' } })).meta.memoryArm
    ).toBe('pooled');
    const old = JSON.stringify({ meta: { arms: {}, memory: { on: true } } });
    expect(parseReplayFile(old).meta.memoryArm).toBe('unrecorded');
    const report = {
      base: 'off',
      sources: [
        {
          source: 'placed',
          method: 'verdict-only',
          replayed: 1,
          audited: 1,
          arms: [
            { arm: 'on', fixed: 1, newlyWrong: 0, changed: 1, unchanged: 0, changedUnjudged: 0 },
          ],
        },
      ],
    } as never;
    const [row] = replayBarRows(report, 'on', { set: 's', scorer: 'abcdef1', memory: 'per-horse' });
    expect(row).toMatch(/; memory per-horse$/);
    expect(unstatedRows(row!)).toBe(0);
    const [none] = replayBarRows(report, 'on', {
      set: 's',
      scorer: 'abcdef1',
      memory: 'unrecorded',
    });
    expect(unstatedRows(none!)).toBe(1);
  });

  it('C: every Replay row of an authority file names its memory; the older rows only shrink', () => {
    const bad: string[] = [];
    const seen = new Set<string>();
    for (const f of readdirSync(DIR).sort()) {
      if (f === 'README.md' || !/^[A-Za-z][A-Za-z0-9]*\.md$/.test(f)) continue;
      const option = f.slice(0, -3);
      seen.add(option);
      const n = unstatedRows(readFileSync(join(DIR, f), 'utf8'));
      const allowed = UNSTATED[option] ?? 0;
      if (n > allowed)
        bad.push(
          `${f}: ${n} Replay rows name no memory (allowed ${allowed}); end the row with "; memory per-horse|pooled|off"`
        );
      if (n < allowed)
        bad.push(
          `${f}: ${n} Replay rows name no memory, the closed list says ${allowed}; lower it`
        );
    }
    for (const option of Object.keys(UNSTATED))
      if (!seen.has(option)) bad.push(`${option}: listed, no file`);
    expect(bad).toEqual([]);
    expect(Object.keys(UNSTATED).length).toBeLessThanOrEqual(LISTED_FILES);
    expect(Object.values(UNSTATED).reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(LISTED_ROWS);
  });

  it('D: both entry points choose the memory here and write the arm into their header', () => {
    for (const f of ['horse-memory-replay.ts', 'audited-node-option-replay.ts']) {
      const src = readFileSync(join(ROOT, 'server', 'scripts', f), 'utf8');
      expect(src, f).toContain('replayMemoryArmFor({');
      expect(src, f).toContain('replayMemoryArmStatement(memoryArm)');
    }
    const audited = readFileSync(
      join(ROOT, 'server/scripts/audited-node-option-replay.ts'),
      'utf8'
    );
    expect(audited).toContain('arm: memoryArm');
    const job = readFileSync(join(ROOT, 'server/src/benchmark/MemoryOnRealNodeReplay.ts'), 'utf8');
    expect(job).toMatch(/memoryArm: !opts\.memory\.history/);
  });
});

/** The size of the closed list when it was written; it may only fall. */
const LISTED_FILES = 113;
const LISTED_ROWS = 253;
