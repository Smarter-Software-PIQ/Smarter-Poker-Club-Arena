import { expect, type BrowserContext, type Page, type TestInfo } from '@playwright/test';
import { describeDecisionWait } from './decisionWait';

type FoldFrame = {
  at: number;
  hand: string;
  faces: string[];
  flight: number;
  canAct: boolean;
  panelTop: number | null;
  heroX: number | null;
  rowX: number | null;
  rowY: number | null;
  heroY: number | null;
  feltTop: number | null;
  feltHeight: number | null;
};

declare global {
  interface Window {
    lightningFoldProof?: {
      frames: FoldFrame[];
      running: boolean;
      /** Resolves after this many frames the browser painted, whatever the page's clock is doing. */
      painted: (count: number) => Promise<void>;
    };
    lightningDecisionArrivals?: Array<{ at: number; turnStart: number }>;
    lightningNextFrame?: (paint: FrameRequestCallback) => number;
  }
}

/**
 * Stamp, on the page's own clock, the moment each engine frame that names a turn reaches the page (the socket's
 * message event, before the app's own listeners run). Install before the page loads.
 *
 * WHY (2026-12-11, lane L4 flaky-timing). The decision budget was measured from `Date.now()` in the test process taken
 * BEFORE the harness sent the snapshot, so it charged the app for the Playwright route carrying the frame from the
 * test process to the browser. On a loaded hosted runner WebKit received it late and the gate read 28745 and 28871
 * against 29000 (lightning-hero-cards.pw.ts, 2026-12-10 and 2026-12-11) on changes that touched no client code. In
 * production that leg is the network, which the app does not control and which the server's turn clock already
 * carries; what the app owns is the time from the frame's arrival to a hit-testable decision, so that is what is held
 * to one second.
 */
export async function recordDecisionArrivals(target: Page | BrowserContext): Promise<void> {
  await target.addInitScript(() => {
    const arrivals: Array<{ at: number; turnStart: number }> = [];
    window.lightningDecisionArrivals = arrivals;
    window.lightningNextFrame = window.requestAnimationFrame.bind(window);
    const stamped = new WeakSet<object>();
    const stamp = (Base: typeof WebSocket): typeof WebSocket => {
      if (stamped.has(Base)) return Base;
      class Stamped extends Base {
        constructor(url: string | URL, protocols?: string | string[]) {
          super(url, protocols);
          this.addEventListener('message', (event: MessageEvent) => {
            const at = Date.now();
            if (typeof event.data !== 'string') return;
            const turn = /"turn_start_time_ms":(\d+)/.exec(event.data);
            if (turn && Number(turn[1]) > 0) arrivals.push({ at, turnStart: Number(turn[1]) });
          });
        }
      }
      stamped.add(Stamped);
      return Stamped;
    };
    // Playwright's routeWebSocket installs its own WebSocket after this script runs: whatever class is put on the
    // window later is stamped the same way, so the page's socket is always one that records its frames.
    let current = stamp(window.WebSocket);
    Object.defineProperty(window, 'WebSocket', {
      configurable: true,
      get: () => current,
      set: (next: typeof WebSocket) => {
        current = stamp(next);
      },
    });
  });
}

/** What presentation may take of the turn: the whole budget, on the app's own clock. */
export const PRESENTATION_BUDGET_MS = 1000;
const STEP_MS = 50;

/**
 * Hand the page its turn with the app's clock stopped, then give the app that clock back a step at a time until the
 * decision can be tapped, and never more than the budget. Call `recordDecisionArrivals(page.context())` and
 * then `page.clock.install()` before the page loads, so every timer the app sets, before the turn or after it, is on this
 * clock and the frames that are recorded are the browser's.
 *
 * WHY (2026-12-31). The budget was read from the wall between the frame's arrival and the first tappable painted
 * frame, so it also charged the app for the machine: with nothing on the app's side but a render, a busy runner took
 * 1043 ms over it and the gate failed on changes that touched no client code (job 164301602663). What the app decides
 * is how long it makes the player wait: its holds, its animation timers, its animation frames. Those all run on the
 * page's clock, so that clock is what is measured, and a machine that draws slowly is only waited for. An app that
 * holds the controls back for more than a second never shows them here, on any machine.
 */
export async function turnOnTheAppsClock(
  page: Page,
  send: (decisionAt: number) => void
): Promise<number> {
  // The clock can only be stopped ahead of where it is, and a busy machine takes a while to reach it.
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 2000);
  // Everything the page already has to do is done before it is given more time: two frames the browser really painted.
  const painted = () => page.evaluate(() => window.lightningFoldProof?.painted(2));
  // They are the browser's own only if they go on with the clock stopped. Said here, not by the test running out of time.
  const went = await Promise.race([
    painted().then(() => true),
    new Promise<boolean>((done) => setTimeout(() => done(false), 30_000)),
  ]);
  expect(went, 'frames are painted while the page clock is stopped').toBe(true);
  const decisionAt = await page.evaluate(() => Date.now());
  // The engine's clock, which is this process's, catches up, so the turn is not one from the future.
  await page.waitForTimeout(Math.max(0, decisionAt - Date.now()));
  send(decisionAt);
  const tappable = () =>
    page.evaluate(
      (from) => window.lightningFoldProof?.frames.some((f) => f.at >= from && f.canAct) ?? false,
      decisionAt
    );
  await page.waitForFunction(
    (turn) => window.lightningDecisionArrivals?.some((arrival) => arrival.turnStart === turn),
    decisionAt,
    { polling: 50 }
  );
  await painted();
  for (let given = 0; given < PRESENTATION_BUDGET_MS && !(await tappable()); given += STEP_MS) {
    await page.clock.runFor(STEP_MS);
    await painted();
  }
  expect(
    await tappable(),
    'the decision can be tapped within one second of the turn, on the app clock'
  ).toBe(true);
  await page.clock.resume();
  return decisionAt;
}

/** Capture the touch itself and each following painted opportunity, including blank and dealing frames. */
export async function tapLightningFold(page: Page, room: string, handId: string) {
  const fold = page.locator('.pre-action-btn.fold');
  await expect(fold).toBeVisible();
  await expect(page.locator('.table-art-cover')).toBeHidden({ timeout: 15_000 });
  await fold.evaluate((button) => {
    button.addEventListener(
      'pointerdown',
      () => {
        // The browser's own frames: they are painted whether or not the page's clock is stopped.
        const nextFrame = window.lightningNextFrame ?? window.requestAnimationFrame.bind(window);
        const proof = {
          frames: [] as FoldFrame[],
          running: true,
          painted: async (count: number) => {
            for (let n = 0; n < count; n++)
              await new Promise<void>((done) => nextFrame(() => done()));
          },
        };
        window.lightningFoldProof = proof;
        const sample = () => {
          if (!proof.running) return;
          const hero = document.querySelector('.seat--hero');
          const row = hero?.querySelector('.seat__cards--hero');
          const faces = Array.from(row?.querySelectorAll('.seat__card--face') ?? []).filter(
            (face) =>
              getComputedStyle(face).opacity === '1' && face.getBoundingClientRect().width > 0
          );
          const action = document.querySelector<HTMLButtonElement>(
            '.action-panel--active .action-btn:not(:disabled)'
          );
          const box = action?.getBoundingClientRect();
          const hit =
            box && document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
          const felt = document.querySelector('.table-scaler')?.getBoundingClientRect();
          proof.frames.push({
            at: Date.now(),
            hand: document.querySelector('.table-brand__hand')?.textContent?.trim() ?? '',
            faces: faces.map((face) => face.querySelector('img')?.alt ?? ''),
            flight: document.querySelectorAll('.deal-animation__card').length,
            canAct: Boolean(action && hit && action.contains(hit)),
            panelTop: box?.top ?? null,
            heroX: hero?.getBoundingClientRect().left ?? null,
            rowX: row?.getBoundingClientRect().left ?? null,
            rowY: row?.getBoundingClientRect().top ?? null,
            heroY: hero?.getBoundingClientRect().top ?? null,
            feltTop: felt?.top ?? null,
            feltHeight: felt?.height ?? null,
          });
          nextFrame(sample);
        };
        sample();
      },
      { once: true, capture: true }
    );
  });
  // WebKit's low-level mobile tap uses visual-viewport coordinates when the
  // table changes the viewport meta to its 600px logical felt. Its locator
  // tap passes the unscaled layout point (below the physical screen).
  const webkit = page.context().browser()?.browserType().name() === 'webkit';
  const point = await fold.evaluate((button) => {
    const box = button.getBoundingClientRect();
    const x = box.left + box.width / 2,
      y = box.top + box.height / 2;
    const hit = document.elementFromPoint(x, y);
    const viewport = window.visualViewport;
    return {
      hitsFold: button.contains(hit),
      x: (x - (viewport?.offsetLeft ?? 0)) * (viewport?.scale ?? 1),
      y: (y - (viewport?.offsetTop ?? 0)) * (viewport?.scale ?? 1),
      scale: viewport?.scale ?? 1,
    };
  });
  expect(point.hitsFold).toBe(true);
  const [request] = await Promise.all([
    page.waitForRequest((r) => r.method() === 'POST' && new URL(r.url()).pathname === '/action'),
    webkit && point.scale !== 1 ? page.touchscreen.tap(point.x, point.y) : fold.tap(),
  ]);
  expect(request.postDataJSON()).toMatchObject({
    tableId: room,
    action: 'fast_fold',
    actionContext: 'lightning-hand:' + handId,
  });
}

export async function verifyLightningFoldFrames(
  page: Page,
  hand: number,
  decisionAt: number,
  durationMs: number,
  expectedCards: string[],
  testInfo?: TestInfo
) {
  const frames = await page.evaluate(() => {
    const proof = window.lightningFoldProof;
    if (!proof) throw new Error('Missing fold pointerdown');
    proof.running = false;
    return proof.frames;
  });
  // the moment the decision's frame reached the page (recordDecisionArrivals), on the page's clock
  const arrivedAt = await page.evaluate(
    (turnStart) =>
      window.lightningDecisionArrivals?.find((arrival) => arrival.turnStart === turnStart)?.at ??
      null,
    decisionAt
  );
  const handLabel = 'Hand #' + hand;
  const first = frames.findIndex(
    (frame) => frame.hand === handLabel && frame.faces.length === 5 && frame.canAct
  );
  const decision = frames[first];
  const remaining = decision ? decisionAt + durationMs - decision.at : null;
  const presentationMs = decision && arrivedAt !== null ? decision.at - arrivedAt : null;
  // Preserve the timing and first failing geometry when an assertion ends the live run.
  if (testInfo) {
    await testInfo.attach('lightning-fold-frames.json', {
      body: JSON.stringify({
        decisionAt,
        arrivedAt,
        deliveryMs: arrivedAt === null ? null : arrivedAt - decisionAt,
        presentationMs,
        observedRemainingMs: remaining,
        frames,
      }),
      contentType: 'application/json',
    });
  }
  expect(first, 'a complete private hand and hit-testable decision appeared').toBeGreaterThan(0);
  expect(
    arrivedAt,
    'the decision frame was stamped on arrival (recordDecisionArrivals before the page loads)'
  ).not.toBeNull();
  // Presentation may consume at most one second after the authoritative actor arrives: measured from the frame's
  // arrival in the page, not from when the test process handed it to the harness.
  expect(
    presentationMs!,
    'the decision is hit-testable after its frame arrives'
  ).toBeGreaterThanOrEqual(0);
  expect(
    durationMs - presentationMs!,
    `presentation consumed at most one second of the turn after the frame arrived (${describeDecisionWait(frames, arrivedAt, first, handLabel)})`
  ).toBeGreaterThanOrEqual(durationMs - 1000);
  expect([...decision.faces].sort()).toEqual([...expectedCards].sort());
  expect(decision.faces).not.toEqual(frames[0].faces);
  for (const frame of frames) {
    expect(Math.abs(frame.feltTop! - frames[0].feltTop!)).toBeLessThanOrEqual(1);
    expect(Math.abs(frame.feltHeight! - frames[0].feltHeight!)).toBeLessThanOrEqual(1);
  }
  expect(
    frames.filter((frame) => frame.flight > 0).every((frame) => frame.hand === handLabel)
  ).toBe(true);
  const successor = frames.slice(frames.findIndex((frame) => frame.hand === handLabel));
  expect(successor.every((frame) => frame.hand === handLabel)).toBe(true);
  expect(
    successor.some((frame) => frame.flight === 30),
    'five rounds for six seats'
  ).toBe(true);
  expect(successor.every((frame) => !frame.flight || (!frame.faces.length && !frame.canAct))).toBe(
    true
  );
  const ready = frames.slice(first);
  for (const frame of ready) {
    expect(frame.faces).toEqual(decision.faces);
    expect(frame.canAct).toBe(true);
    expect(Math.abs(frame.panelTop! - decision.panelTop!)).toBeLessThanOrEqual(1);
    expect(Math.abs(frame.heroX! - decision.heroX!)).toBeLessThanOrEqual(1);
    expect(Math.abs(frame.rowX! - decision.rowX!)).toBeLessThanOrEqual(1);
    expect(Math.abs(frame.rowY! - decision.rowY!), 'hero card row top').toBeLessThanOrEqual(1);
    expect(Math.abs(frame.heroY! - decision.heroY!), 'hero seat top').toBeLessThanOrEqual(1);
  }
  return { decisionAt, arrivedAt, presentationMs, observedRemainingMs: remaining, frames };
}
