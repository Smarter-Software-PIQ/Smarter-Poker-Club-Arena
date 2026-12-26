/**
 * THE WAIT ON THE MAC IS MEASURED (2026-12-25).
 *
 * One lock let one push through at a time for a month. The head of the line had
 * waited 66 minutes, and pushes were being refused, before anybody measured it:
 * the push-to-live record starts when GitHub sees the push, and this wait is
 * before that. scripts/agent-push.sh now writes one line for each push that
 * landed, failed or was refused, and `node scripts/push-to-live.mjs` prints them.
 *
 * The line is written for real, end to end, by the heavy-push case of
 * tests/a-light-push-never-waits-for-a-heavy-one.law.test.ts.
 *
 * Registry: docs/laws.d/the-wait-on-the-mac-is-measured.md
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pushTimes } from '../scripts/push-to-live.mjs';

const helper = readFileSync(resolve('scripts/agent-push.sh'), 'utf8');
const now = 1_800_000_000;
const line = (outcome: string, wait_s: number, push_s: number, ago = 60) =>
  JSON.stringify({ at: now - ago, class: 'light', outcome, wait_s, push_s });

describe('the wait on the Mac is measured', () => {
  it('says how many landed, how long they waited and the longest wait', () => {
    const said = pushTimes(
      [line('landed', 6, 120), line('landed', 0, 60), line('landed', 12, 90)].join('\n'),
      now
    );
    expect(said).toContain('3 landed, 0 failed, 0 refused');
    expect(said).toContain('waited median 0.1, longest 0.2; then took median 1.5.');
    expect(said).not.toContain('Over the');
  });

  it('says so when a push waited past the budget or was refused', () => {
    // December 25: the head of the line had waited 66 minutes.
    expect(pushTimes(line('landed', 66 * 60, 90), now)).toMatch(
      /longest 66;.*Over the 3 minute budget/
    );
    expect(pushTimes(line('refused', 5, 0), now)).toMatch(
      /0 landed, 0 failed, 1 refused.*Over the/
    );
  });

  it('never shows an absent, old or broken record as zero minutes', () => {
    for (const text of ['', undefined, line('landed', 1, 1, 90_000), '{"at":', '{"at":null}\n[]'])
      expect(pushTimes(text, now)).toBe(
        'Pushes from this machine, last 24 hours: none recorded (not measured, not zero).\n'
      );
  });

  it('is written on every way out that asked for a turn, and can never change the push', () => {
    const body = /\npush_time\(\) \{\n([\s\S]*?)\n\}\n/.exec(helper)?.[1] ?? '';
    expect(body.trimEnd().endsWith('return 0')).toBe(true);
    expect(body).toContain('2>/dev/null');
    // No branch, path or commit: the clone's Git folder is shared by every agent.
    expect(body).not.toMatch(/BRANCH|HEAD_SHA|PWD/);
    const at = (text: string) => {
      expect(helper.split(text), text).toHaveLength(2);
      return helper.indexOf(text);
    };
    expect(at('|| push_time refused\n')).toBeLessThan(at('PUSH_ADMITTED=$(date +%s)\n'));
    // The turn has come only after both lines and the load wait.
    expect(at('PUSH_ADMITTED=$(date +%s)\n')).toBeGreaterThan(
      helper.lastIndexOf('hq_acquire "agent-push')
    );
    expect(at('  push_time failed\n')).toBeGreaterThan(at('PHASE=verify\n'));
    // Landed is written only once the remote has answered with this commit.
    expect(at('push_time landed\n')).toBeGreaterThan(at('if [ "$REMOTE_SHA" != "$HEAD_SHA" ]'));
  });
});
