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
 * event clears that at once. Since 2026-12-22 a pass already known to change
 * nothing does not run, an unfinished one is not started over for every small
 * event, and a flood of costly passes leaves the page most of its time. The settle check records what broke each quiet
 * run inside its loop. src/hooks/layoutPassBudget.ts,
 * tests/e2e/support/thePostItSeat/sceneCases.ts.
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import {
  LAYOUT_PASS_COSTLY_MS,
  LAYOUT_PASS_HOLD_MS,
  LAYOUT_PASS_QUIET_MS,
  LAYOUT_PASS_REST_RATIO,
  LAYOUT_PASS_STREAK_LIMIT,
  createLayoutPassBudget,
} from '../src/hooks/layoutPassBudget';
import { createFixedPoint, tablePicture } from '../src/hooks/tablePicture';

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

  /** Something asks for a pass every frame, half of it from outside. */
  function flood(cost: number, seconds = 30) {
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
     above was never reached; each pass simply cost 150 ms and more. */
  it.each([[120], [200]])(
    'a flood of passes that cost %i ms each leaves the page most of its time',
    (cost) => {
      const { share, longestWait } = flood(cost);
      expect(share).toBeLessThanOrEqual(0.25);
      expect(longestWait).toBeLessThanOrEqual(LAYOUT_PASS_HOLD_MS);
    }
  );

  it('an isolated change is never made to wait, however slow the device', () => {
    const budget = createLayoutPassBudget();
    for (let t = 0; t < 20_000; t += 2_000) {
      expect(budget.request(t % 4_000 === 0, t)).toBe(0);
      budget.ran(t);
      budget.finished(t + 300);
    }
  });

  it('a device whose passes are not costly is never charged', () => {
    const budget = createLayoutPassBudget();
    for (let t = 0; t < 1_000; t += LAYOUT_PASS_COSTLY_MS) {
      budget.ran(t);
      budget.finished(t + LAYOUT_PASS_COSTLY_MS);
      expect(budget.rest(t + LAYOUT_PASS_COSTLY_MS)).toBe(0);
    }
  });

  it('an unfinished pass is not started over at once, and the pause ends', () => {
    const budget = createLayoutPassBudget();
    budget.ran(0);
    budget.finished(50);
    expect(budget.pause(50)).toBe(50 * LAYOUT_PASS_REST_RATIO);
    expect(budget.pause(50 + 50 * LAYOUT_PASS_REST_RATIO)).toBe(0);
    budget.ran(1_000);
    budget.finished(1_900);
    expect(budget.pause(1_900)).toBe(LAYOUT_PASS_HOLD_MS);
  });

  /* 2026-12-22: over ten ordinary turns 123 passes ran and none changed a
     style. Most were asked for by a card's light trail, a glow or a colour. */
  describe('a pass that is known to change nothing does not run', () => {
    const table = () => {
      const page = document.createElement('div');
      page.className = 'table-page';
      page.innerHTML =
        '<div class="seat"><div class="seat__cards" style="left: 1px"></div><div class="seat__timer-ring"><i></i></div><div class="deal-animation"><b></b></div></div>';
      document.body.append(page);
      return page;
    };
    afterEach(() => document.body.replaceChildren());

    it('only a whole pass that left the picture it found is proof, and any change ends it', () => {
      const page = table();
      const point = createFixedPoint();
      const seen = tablePicture(page);
      expect(point.known(seen)).toBe(false);
      point.learn(null, seen); // stopped early
      expect(point.known(seen)).toBe(false);
      point.learn(seen, `${seen} moved`); // changed something
      expect(point.known(seen)).toBe(false);
      point.learn(seen, tablePicture(page));
      expect(point.known(tablePicture(page))).toBe(true);
      page.querySelector<HTMLElement>('.seat__cards')!.style.left = '2px';
      expect(point.known(tablePicture(page))).toBe(false);
    });

    it.each([
      ['a class', (page: HTMLElement) => page.firstElementChild!.classList.add('seat--folded')],
      ['a data attribute', (page: HTMLElement) => page.setAttribute('data-seats', '6')],
      [
        'a new element',
        (page: HTMLElement) => page.firstElementChild!.append(document.createElement('i')),
      ],
      [
        'a box that moved',
        (page: HTMLElement) => {
          page.firstElementChild!.getBoundingClientRect = () => new DOMRect(9, 9, 9, 9);
        },
      ],
    ])('%s is a different picture', (_what, change) => {
      const page = table();
      const before = tablePicture(page);
      change(page);
      expect(tablePicture(page)).not.toBe(before);
    });

    it('a timer or a deal trail is not part of the picture', () => {
      const page = table();
      const before = tablePicture(page);
      page.querySelector<HTMLElement>('.seat__timer-ring i')!.style.opacity = '0.3';
      page.querySelector('.deal-animation')!.className = 'deal-animation deal-animation--on';
      expect(tablePicture(page)).toBe(before);
    });

    it('a request from outside the table always runs its pass', () => {
      expect(hook).toMatch(
        /const request = \(external: boolean\) => \{\s*if \(external\) mustPlace = true;/
      );
      expect(hook).toMatch(
        /if \(!mustPlace && fixedPoint\.known\(before\)\) return;\s*mustPlace = false;/
      );
      expect(hook).toMatch(
        /fixedPoint\.learn\(ranToItsEnd \? before : null, tablePicture\(page\)\);/
      );
      // What the picture cannot show says so: the portrait solver, the refit.
      expect(hook.match(/mustPlace = true;/g)).toHaveLength(3);
    });
  });

  it('every pass is timed, and nothing asks for a frame around the budget', () => {
    expect(hook).toMatch(
      /budget\.ran\(performance\.now\(\)\);\s*place\(\);\s*budget\.finished\(performance\.now\(\)\);/
    );
    // The portrait refit used to call runFrame() every frame, up to 240 times.
    expect(hook).not.toMatch(/requestAnimationFrame\(\(\) => runFrame\(\)\)/);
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
