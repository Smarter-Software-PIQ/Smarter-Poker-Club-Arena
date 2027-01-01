/**
 * PUBLISHING HAS TWO LANES (2026-12-26).
 *
 * 25 merges landed between 4:14 and 4:19 AM Chicago. Up to ten publications
 * tested at once on sixteen machines each, starved one another, and the last
 * merge was live thirty minutes later. Every publication ships the tip of main
 * as it is when it starts, so two at a time are enough and the newest waiting
 * one carries the rest. The real expression from the workflow is run here.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const wf = parse(readFileSync('.github/workflows/publish-club-arena.yml', 'utf8'));
const expression = /^publish-club-arena-\$\{\{ ([\s\S]+) \}\}$/.exec(wf.concurrency.group)![1];
const laneOf = (run_number: number, event_name = 'push') =>
  Function(
    'github',
    'endsWith',
    'format',
    `return ${expression}`
  )(
    { event_name, run_number, run_id: 9000 + run_number },
    (value: unknown, end: string) => String(value).endsWith(end),
    (text: string, value: unknown) => text.replace('{0}', String(value))
  ) as string;

/** GitHub's rule: one running and one waiting per group; a newer arrival ends the waiting one. */
function publish(merges: number[], minutes: number) {
  const running: Record<string, number> = {};
  const waiting: Record<string, number> = {};
  const live: { tip: number; at: number }[] = [];
  let most = 0;
  let started = 0;
  const start = (lane: string, now: number) => {
    running[lane] = now + minutes;
    started += 1;
    most = Math.max(most, Object.keys(running).length);
    // The tip is read when the run starts, not when it was asked for.
    live.push({ tip: merges.filter((at) => at <= now).length, at: now + minutes });
  };
  for (let now = 0; now < 200; now += 0.25) {
    for (const lane of Object.keys(running))
      if (running[lane] <= now) {
        delete running[lane];
        if (lane in waiting) {
          delete waiting[lane];
          start(lane, now);
        }
      }
    merges.forEach((at, i) => {
      if (at !== now) return;
      const lane = laneOf(i + 1);
      if (lane in running) waiting[lane] = i + 1;
      else start(lane, now);
    });
  }
  const liveAt = merges.map((_, i) => Math.min(...live.filter((l) => l.tip > i).map((l) => l.at)));
  return { most, started, liveAt };
}

describe('publishing has two lanes', () => {
  it('pushes take the lanes in turn', () => {
    const lanes = Array.from({ length: 40 }, (_, i) => laneOf(i + 1));
    expect(new Set(lanes)).toEqual(new Set(['lane-1', 'lane-2']));
    lanes.slice(1).forEach((lane, i) => expect(lane).not.toBe(lanes[i]));
  });

  it('a dispatch never shares a lane, so an undo is never ended by a merge', () => {
    const asked = [1, 2, 3].map((n) => laneOf(n, 'repository_dispatch'));
    expect(asked).toEqual(['request-9001', 'request-9002', 'request-9003']);
  });

  it('a publication that started is never cancelled', () => {
    expect(wf.concurrency['cancel-in-progress']).toBe(false);
  });

  it('the tip of main is read inside the run, which is what makes an ended one harmless', () => {
    const target = wf.jobs['publish-needed'].steps.find((s: any) => s.id === 'target');
    expect(target.run).toContain('commits/main');
    expect(target.run).toContain('TARGET="$TIP"');
    expect(wf.jobs['client-publication'].with.target_sha).toBe(
      '${{ needs.publish-needed.outputs.target_sha }}'
    );
  });

  it('a burst of 25 needs four publications, two at a time, and every merge goes live', () => {
    const burst = Array.from({ length: 25 }, (_, i) => i * 0.25);
    const { most, started, liveAt } = publish(burst, 8);
    expect(most).toBe(2);
    expect(started).toBe(4);
    liveAt.forEach((at, i) => expect(at - burst[i]).toBeLessThanOrEqual(16));
  });

  it('a merge every five minutes never waits', () => {
    const steady = Array.from({ length: 12 }, (_, i) => i * 5);
    const { liveAt } = publish(steady, 8);
    liveAt.forEach((at, i) => expect(at - steady[i]).toBe(8));
  });

  it('merges that never stop still go live', () => {
    const constant = Array.from({ length: 300 }, (_, i) => i * 0.5);
    publish(constant, 8).liveAt.forEach((at, i) =>
      expect(at - constant[i]).toBeLessThanOrEqual(16)
    );
  });
});
