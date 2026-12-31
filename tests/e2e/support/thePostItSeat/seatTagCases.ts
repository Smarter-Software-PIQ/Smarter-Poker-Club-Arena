/**
 * A SEAT'S TAGS AND ITS POST-IT NEVER SHARE A PLACE (2026-12-30). Registered by
 * tests/e2e/css/the-post-it-is-never-under-the-plate.spec.ts.
 *
 * SITTING OUT was printed under the post-it and DISCONNECTED across it. The
 * post-it's own cases ask which element answers a tap, and these tags let taps
 * through, so nothing failed. Here the painted boxes are compared, on small and
 * ordinary phones and a desktop, six-max and nine-handed, avatars on and off.
 *
 * One case in this file, on purpose: see avatarsOffCases.ts.
 */
import { expect, test } from '@playwright/test';
import { mountLightScene } from './lightScene';

const SCREENS = [
  { width: 320, height: 568 },
  { width: 393, height: 852 },
  { width: 1280, height: 800 },
];

export function registerSeatTagCases(_test: typeof test, _expect: typeof expect) {
  test('a sitting-out or disconnected tag and the post-it are both whole', async ({ browser }) => {
    test.setTimeout(120_000);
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
            },
            viewport
          );
          const report = await page.evaluate(() => {
            const problems: string[] = [];
            let compared = 0;
            for (const marker of document.querySelectorAll('.seat__note-marker')) {
              const seat = marker.closest('.seat')!;
              const tag = seat.querySelector('.seat__sitout-badge, .seat__disconnect-label')!;
              const [m, t] = [marker, tag].map((el) => el.getBoundingClientRect());
              const x = Math.min(m.right, t.right) - Math.max(m.left, t.left);
              const y = Math.min(m.bottom, t.bottom) - Math.max(m.top, t.top);
              const who = `seat ${seat.getAttribute('data-seat-num')} ${tag.className}`;
              compared++;
              // The post-it leans 8 degrees: its box is about 2px wider than it is.
              if (x > 2 && y > 2) problems.push(`${who}: ${x.toFixed(1)}x${y.toFixed(1)} shared`);
              if (t.left < -1 || t.right > innerWidth + 1 || t.top < 0)
                problems.push(`${who}: off screen (${t.left.toFixed(1)}, ${t.top.toFixed(1)})`);
            }
            return { compared, problems };
          });
          expect(report, `${viewport.width}px ${seats}-max, avatars ${showAvatar}`).toEqual({
            compared: 5,
            problems: [],
          });
          await page.close();
        }
  });
}
