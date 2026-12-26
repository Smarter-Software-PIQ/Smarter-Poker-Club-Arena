/**
 * LAW: A SWAP IS READ FOR LATE HANDS AFTER IT SHIPS (2026-12-26).
 *
 * The practice tournament judges a build before it ships. Nothing compared real
 * hands before and after a swap: the December 24 delay was found by a player.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
// @ts-expect-error plain ESM operations module
import {
  READING_SQL,
  compare,
  msUntilReadable,
} from '../scripts/operations/late-hands-after-swap.mjs';

const at = '2026-12-26T16:05:16Z';
const row = (kind: string, side: string, hands: number, late: number) => ({
  kind,
  side,
  hands,
  late,
  p95: 7,
});
const tournament = (after: [number, number], before: [number, number]) =>
  compare({
    swappedAt: at,
    readings: [row('tournament', 'after', ...after), row('tournament', 'before', ...before)],
  });

describe('late hands after a swap', () => {
  it('is quiet on the swaps of December 25 and 26', () => {
    // 10 AM, 1 PM, 7 PM: [graded, late] in the half hour after, and the hour before.
    for (const [after, before] of [
      [
        [290, 0],
        [2230, 5],
      ],
      [
        [1067, 6],
        [900, 2],
      ],
      [
        [2484, 11],
        [2100, 9],
      ],
    ] as Array<[[number, number], [number, number]]>)
      expect(tournament(after, before).verdict).toBe('fine');
  });

  it('is red on the December 24 rate', () => {
    const result = tournament([1000, 136], [1000, 6]);
    expect(result.verdict).toBe('worse');
    expect(result.lines.join()).toContain('136 of 1000 hands late (13.6%)');
  });

  it('does not blame a new build for lateness it inherited', () => {
    expect(tournament([1000, 60], [1000, 40]).verdict).toBe('fine');
  });

  it('says when it could not tell', () => {
    expect(compare({ swappedAt: null, readings: [] }).verdict).toBe('could_not_tell');
    expect(tournament([40, 9], [900, 2]).verdict).toBe('could_not_tell');
    expect(compare({ swappedAt: at, readings: [] }).verdict).toBe('could_not_tell');
    const run = spawnSync('node', ['scripts/operations/late-hands-after-swap.mjs', 'x'], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH },
    });
    expect(run.status).toBe(3);
    expect(run.stdout).toContain('could not tell');
  });

  it('waits until the last window it reads is written', () => {
    const first = Date.parse(at);
    expect(msUntilReadable(at, first)).toBe(42 * 60_000);
    expect(msUntilReadable(at, first + 60 * 60_000)).toBe(0);
    expect(msUntilReadable(null)).toBe(0);
  });

  it('only reads, and its reader is the cutover log', () => {
    expect(READING_SQL).not.toMatch(/\b(insert|update|delete|create|alter)\b/i);
    const text = readFileSync('.github/workflows/late-hands-after-swap.yml', 'utf8');
    const workflow = parse(text);
    expect(workflow.on.workflow_run.workflows).toEqual([
      'Auto-Deploy Hetzner Engine (on server/ changes)',
    ]);
    expect(workflow.jobs.read.permissions).toEqual({ contents: 'read', issues: 'write' });
    expect(text).toContain('issues/11599/comments');
    expect(text).not.toMatch(/\/dispatches|gh workflow run/);
    expect(readFileSync('scripts/operations/late-hands-after-swap.mjs', 'utf8')).toContain(
      'default_transaction_read_only=on'
    );
  });
});
