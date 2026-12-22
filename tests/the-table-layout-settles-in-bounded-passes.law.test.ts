/**
 * LAW: THE TABLE LAYOUT SETTLES IN A BOUNDED NUMBER OF PASSES (2026-12-17).
 *
 * Why it broke: useProtectedCardLayout re-runs its full placement pass on
 * every reaction it watches (resize and mutation observers, motion ends,
 * portrait metadata). A pass that writes something one of those observers
 * reports, and the next pass writing it back, feeds itself every frame. A
 * WebKit CI runner showed it on the small-desktop nine-seat post-it scene:
 * the scene never stopped moving for 8 s, and the settle check could not even
 * say what moved, because its report diffed two snapshots taken back to back.
 *
 * What holds now: self-driven passes run at most LAYOUT_PASS_STREAK_LIMIT
 * times in an unbroken run, then once per LAYOUT_PASS_HOLD_MS; any outside
 * event clears that at once. A pass that cost more than two frames is also
 * followed by a rest of four times its cost, for every requester (2026-12-22). The settle check records what broke each quiet
 * run inside its loop. src/hooks/layoutPassBudget.ts,
 * tests/e2e/support/thePostItSeat/sceneCases.ts.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  LAYOUT_PASS_FREE_MS,
  LAYOUT_PASS_HOLD_MS,
  LAYOUT_PASS_QUIET_MS,
  LAYOUT_PASS_REST_RATIO,
  LAYOUT_PASS_STREAK_LIMIT,
  createLayoutPassBudget,
} from '../src/hooks/layoutPassBudget';

const hook = readFileSync('src/hooks/useProtectedCardLayout.ts', 'utf8');
const settle = readFileSync('tests/e2e/support/thePostItSeat/sceneCases.ts', 'utf8');

/** Drive a self-feeding loop: each pass asks for the next one frame later. */
function runaway(seconds: number) {
  const budget = createLayoutPassBudget();
  let t = 0;
  let passes = 0;
  const end = seconds * 1000;
  while (t < end) {
    const wait = budget.request(false, t);
    t += Math.max(wait, 16);
    budget.ran(t);
    passes++;
  }
  return passes;
}

describe('the table layout settles in a bounded number of passes', () => {
  it('a self-feeding pass drops to one a hold after the limit', () => {
    const passes = runaway(10);
    // 90 passes, then at most one per second for the remaining ~8.5 s.
    expect(passes).toBeLessThanOrEqual(LAYOUT_PASS_STREAK_LIMIT + 10);
    expect(LAYOUT_PASS_STREAK_LIMIT).toBeLessThanOrEqual(120);
    expect(LAYOUT_PASS_HOLD_MS).toBeGreaterThanOrEqual(500);
  });

  it('an outside event clears the hold at once', () => {
    const budget = createLayoutPassBudget();
    let t = 0;
    for (let i = 0; i < LAYOUT_PASS_STREAK_LIMIT; i++) {
      expect(budget.request(false, t)).toBe(0);
      budget.ran(t);
      t += 16;
    }
    expect(budget.request(false, t)).toBeGreaterThan(0);
    expect(budget.request(true, t)).toBe(0);
    expect(budget.streak).toBe(0);
  });

  it('a quiet gap starts a fresh run, so ordinary bursts are never held', () => {
    const budget = createLayoutPassBudget();
    let t = 0;
    for (let burst = 0; burst < 20; burst++) {
      for (let i = 0; i < 40; i++) {
        expect(budget.request(false, t)).toBe(0);
        budget.ran(t);
        t += 16;
      }
      t += LAYOUT_PASS_QUIET_MS + 1;
    }
  });

  /** A table under constant change on a device whose pass costs `cost` ms:
   *  something asks for a pass every frame, half of it from outside. */
  function busyTable(cost: number, seconds = 20) {
    const budget = createLayoutPassBudget();
    let t = 0;
    let spent = 0;
    let longestWait = 0;
    let external = false;
    while (t < seconds * 1000) {
      external = !external;
      const wait = budget.request(external, t);
      longestWait = Math.max(longestWait, wait);
      t += Math.max(wait, 16);
      budget.ran(t);
      t += cost;
      budget.finished(t);
      spent += cost;
    }
    return { share: spent / t, longestWait };
  }

  /* 2026-12-22: budget Android phones waited 3 to 10 s to run a tap. The count
     above was never reached; each pass simply cost 150 ms and more, and an
     ordinary turn asks for about seven of them. */
  it.each([[60], [150], [240]])(
    'a pass that costs %i ms leaves the page four fifths of its time, outside events included',
    (cost) => {
      const { share, longestWait } = busyTable(cost);
      expect(share).toBeLessThanOrEqual(0.21);
      expect(longestWait).toBeLessThanOrEqual(LAYOUT_PASS_HOLD_MS);
    }
  );

  it('a device that finishes a pass inside two frames is never made to rest', () => {
    const budget = createLayoutPassBudget();
    budget.ran(0);
    budget.finished(LAYOUT_PASS_FREE_MS);
    expect(budget.rest(LAYOUT_PASS_FREE_MS)).toBe(0);
    expect(budget.request(false, LAYOUT_PASS_FREE_MS)).toBe(0);
  });

  it('a costly pass is followed by a rest that ends, and the next quick pass clears it', () => {
    const budget = createLayoutPassBudget();
    budget.ran(0);
    budget.finished(100);
    expect(budget.request(true, 100)).toBe(100 * LAYOUT_PASS_REST_RATIO);
    expect(budget.request(false, 300)).toBe(200);
    expect(budget.rest(500)).toBe(0);
    budget.ran(500);
    budget.finished(505);
    expect(budget.rest(505)).toBe(0);
  });

  it('every pass is timed, and nothing asks for a frame around the rest', () => {
    expect(hook).toMatch(
      /budget\.ran\(performance\.now\(\)\);\s*place\(\);\s*budget\.finished\(performance\.now\(\)\);/
    );
    // The portrait refit used to call runFrame() every frame, up to 240 times.
    expect(hook).toMatch(/if \(active\) runWhenRested\(\);/);
    expect(hook).not.toMatch(/requestAnimationFrame\(\(\) => runFrame\(\)\)/);
    // Two callers only: the end of a wait, and the two doors that ask first.
    expect(hook.match(/\brunFrame\(\)/g)).toHaveLength(3);
    // A held request is kept: its timer runs a pass that reads the table then.
    expect(hook).toMatch(/heldTimer = null;\s*if \(active\) runFrame\(\);\s*\}, wait\);/);
  });

  it('the hook routes every pass through the budget', () => {
    expect(hook).toMatch(/import \{ createLayoutPassBudget \} from '\.\/layoutPassBudget'/);
    expect(hook).toMatch(/budget\.ran\(performance\.now\(\)\);\s*place\(\);/);
    expect(hook).toMatch(/const schedule = \(\) => request\(false\);/);
    expect(hook).toMatch(/placeRef\.current = scheduleExternal;/);
    // Only runFrame may ask the browser for a placement frame.
    const rafPasses = hook.match(/requestAnimationFrame\(\(\) => \{\s*frame = null;/g) ?? [];
    expect(rafPasses).toHaveLength(1);
    expect(hook).not.toMatch(/requestAnimationFrame\(\(\) => schedule\(\)\)/);
    expect(hook).toMatch(/clearTimeout\(heldTimer\)/);
  });

  it('the settle check reports what broke each quiet run, from inside its loop', () => {
    expect(settle).toMatch(
      /const resets = \{ boxes: 0, animations: 0, portraits: 0, nodesReplaced: 0 \}/
    );
    expect(settle).toMatch(/unsizedSeen/);
    // The old report diffed two back-to-back snapshots and was always empty.
    expect(settle).not.toMatch(/const cur = snapshot\(\)\.split\('\|'\)/);
  });

  it('the settle deadline fails only a scene that is moving when it is reached', () => {
    /* The loop used to end at the deadline whatever the last pass saw, so a
       page busy with a long placement pass ran fewer than the three passes a
       verdict needs and reported "not settled" with every reset at zero
       (CSS Beat general shard 9, 2026-12-17). The deadline now ends the loop
       only after a pass that saw motion; a quiet pass completes its run. */
    expect(settle).not.toMatch(/while \(performance\.now\(\) < deadline\)/);
    expect(settle).toMatch(/if \(moved && performance\.now\(\) >= deadline\) break;/);
    expect(settle).toMatch(
      /const moved = \(last !== '' && now !== last\) \|\| animating \|\| unsized > 0;/
    );
    // The failure says how busy the page was, so starvation is never silent.
    expect(settle).toMatch(/passes,\s*longestPassMs: Math\.round\(longestPassMs\)/);
    // A page that stops answering is named, with the long tasks it reported.
    expect(settle).toMatch(/the page did not answer within \$\{SETTLE_ANSWER_MS\} ms/);
    expect(settle).toMatch(/console\.log\(\s*`\[long-task\] /);
    // A stalled page's lost time moves the deadline, bounded and reported.
    expect(settle).toMatch(/deadline \+= credit;/);
    expect(settle).toMatch(/SETTLE_STALL_CREDIT - stallCreditMs/);
    expect(settle).toMatch(/stallCreditMs: Math\.round\(stallCreditMs\)/);
    // Portraits that are never sized name every portrait's state.
    expect(settle).toMatch(
      /portraitsNeverSized: unsizedPortraits\(\),\s*withinMs: PORTRAIT_BUDGET_MS,[\s\S]{0,600}portraits: Array\.from\(/
    );
    // The ten- and sixteen-mount wager cases run one at a time per browser.
    expect(settle).toMatch(
      /test\.describe\(\(\) => \{\s*test\.describe\.configure\(\{ mode: 'default' \}\);\s*for \(const vp of \[\s*\{ label: 'small desktop'/
    );
    // A quiet geometry sample must have crossed a browser layout frame,
    // even when background timers keep firing without any frame callbacks.
    expect(settle).toMatch(
      /await new Promise<void>\(\(resolve\) => requestAnimationFrame\(\(\) => resolve\(\)\)\);\s*await frame\(\);\s*const now = snapshot\(\);/
    );
    // The motion budget itself is unchanged.
    expect(settle).toMatch(/export async function settle\(page: Page, budgetMs = 8000, /);
  });
});

describe('bounded cold and in-place all-in scenes', () => {
  it('covers every non-hero chair once with the two full-ring sides independently proved', async () => {
    const { wagerGroups } = await import('./e2e/support/thePostItSeat/wagerGroups');
    for (const seats of [6, 9]) {
      const groups = wagerGroups.filter((group) => group.seats === seats);
      expect(groups.flatMap((group) => [...group.chairs])).toEqual(
        Array.from({ length: seats - 1 }, (_, i) => i + 2)
      );
      for (const group of groups) {
        expect(group.chairs.length).toBeLessThanOrEqual(5);
        if (seats === 9) {
          expect(group.chairs.filter((chair) => chair === 3 || chair === 8)).toHaveLength(1);
        }
      }
    }
    expect(settle).toContain('for (const { seats, chairs } of wagerGroups)');
    expect(settle).toContain('for (const chair of chairs)');
    expect(settle).toContain(
      "expect(slides, 'each full-ring side needs the slide').toBeGreaterThanOrEqual(1)"
    );
  });

  it('installs only the current document scene before the React bundle', () => {
    const mount = settle.slice(
      settle.indexOf('async function mount('),
      settle.indexOf('const LONG_TASK_MS')
    );
    expect(mount).not.toContain('page.addInitScript');
    expect(mount).toMatch(
      /await page\.goto[\s\S]+await page\.evaluate[\s\S]+__SEAT_SCENE = s;[\s\S]+await page\.addScriptTag/
    );
  });
});
