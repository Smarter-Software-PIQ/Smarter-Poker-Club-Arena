/**
 * A SEAT'S TAGS AND ITS POST-IT NEVER SHARE A PLACE (2026-12-30). Registered by
 * tests/e2e/css/the-post-it-is-never-under-the-plate.spec.ts.
 *
 * SITTING OUT was printed under the post-it and DISCONNECTED across it. The
 * post-it's own cases ask which element answers a tap, and these tags let taps
 * through, so nothing failed. Here the painted boxes are compared, on the
 * phone layout, the narrowest window and a desktop, six-max and nine-handed,
 * avatars on and off.
 *
 * One case in this file, on purpose: see avatarsOffCases.ts.
 */
import { expect, test } from '@playwright/test';
import { mountLightScene, PHONE } from './lightScene';

const SCREENS = [PHONE, { width: 320, height: 568 }, { width: 1280, height: 800 }];

export function registerSeatTagCases(_test: typeof test, _expect: typeof expect) {
  test('a sitting-out or disconnected tag and the post-it are both whole', async ({ browser }) => {
    // Twelve scenes at about seven seconds each on CI's WebKit.
    test.setTimeout(240_000);
    for (const viewport of SCREENS)
      for (const seats of [6, 9] as const)
        for (const showAvatar of [true, false]) {
          const page = await browser.newPage();
          await mountLightScene(
            page,
            {
              seats,
              showAvatar,
              notes: Object.fromEntries([1, 2, 3, 4, 5].map((i) => [`p${i}`, { color: 'red' }])),
              statuses: {
                1: 'sitting_out',
                2: 'disconnected',
                3: 'sitting_out',
                4: 'disconnected',
                5: 'sitting_out',
              },
              // A sit-out clock is cash only and a bounty tournament only: never one chair.
              clocks: [1, 3],
              bounties: [2, 4, 5],
            },
            viewport
          );
          const report = await page.evaluate(() => {
            const problems: string[] = [];
            let compared = 0;
            const shared = (a: DOMRect, b: DOMRect) => [
              Math.min(a.right, b.right) - Math.max(a.left, b.left),
              Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top),
            ];
            for (const marker of document.querySelectorAll('.seat__note-marker')) {
              const seat = marker.closest('.seat')!;
              const tag = seat.querySelector('.seat__sitout-badge, .seat__disconnect-label')!;
              const t = tag.getBoundingClientRect();
              const who = `seat ${seat.getAttribute('data-seat-num')} ${tag.className}`;
              compared++;
              // The post-it leans 8 degrees: its box is about 2px wider than it is.
              for (const other of [
                marker,
                ...seat.querySelectorAll('.seat__position-badge, .seat__bounty'),
              ]) {
                const [x, y] = shared(other.getBoundingClientRect(), t);
                if (x > 2 && y > 2)
                  problems.push(`${who} on ${other.className}: ${x.toFixed(1)}x${y.toFixed(1)}`);
              }
              const badge = seat.querySelector('.seat__position-badge');
              if (badge) {
                const [x, y] = shared(
                  badge.getBoundingClientRect(),
                  marker.getBoundingClientRect()
                );
                if (x > 2 && y > 2)
                  problems.push(`${who}: badge on the post-it ${x.toFixed(1)}x${y.toFixed(1)}`);
              }
              if (tag.scrollWidth > tag.clientWidth + 1) problems.push(`${who}: spills its pill`);
              if (t.left < -1 || t.right > innerWidth + 1 || t.top < 0)
                problems.push(`${who}: off screen (${t.left.toFixed(1)}, ${t.top.toFixed(1)})`);
            }
            // Say what was drawn, so a missing piece cannot pass as a clear one.
            const drawn = (css: string) => document.querySelectorAll(css).length;
            return {
              compared,
              bounties: drawn('.seat__bounty'),
              blinds: drawn('.seat__position-badge'),
              problems,
            };
          });
          expect(report, `${viewport.width}px ${seats}-max, avatars ${showAvatar}`).toEqual({
            compared: 5,
            bounties: 3,
            blinds: 2,
            problems: [],
          });
          await page.close();
        }
  });
}
