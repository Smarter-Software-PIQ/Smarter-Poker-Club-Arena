import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fixtureBundle } from '../support/fixtureBundle';

/**
 * THE TOURNAMENT LOBBY'S TAB PANEL KEEPS ITS HEIGHT (2026-11-28)
 *
 * Production post-deploy run 46124486361 failed tournament-watch.spec.ts at
 * "the tab panel must have room to show a tab": at 1280x720 the Tournament
 * Lobby popup's one growing tab panel measured under 200px. Reproduced in a
 * render harness on a mystery bounty event (nine tabs): 203px before #12300,
 * 197px after it, and 140px on a 375x667 phone. The cause was the tab rail:
 * ArenaLobbyConsole.css lays the tabs out as a four-column grid, so nine tabs
 * took three 44px rows (153px) under a ~310px event plaque. The
 * #SmarterDesign skin (TournamentLobbySmarterDesign.css) now keeps every tab
 * on one row that scrolls sideways, which is what the shell
 * (TournamentDetails.css) and the selected-tab scrollIntoView in
 * TournamentDetails.tsx were built for.
 *
 * This loads the real stylesheet stack in the order the lobby gets it, with a
 * header as tall as the measured plaque header, and measures the panel at a
 * phone and at the production verification viewport.
 *
 * 2026-12-17: post-deploy run 50031564626 failed the same assertion again,
 * this time on a running 10 Chip Spin opened from its felt: the next-game
 * notice plus the Diamond Spin plaque, meta row, terms and IN PROGRESS + WATCH
 * made a header of about 500px, and the panel kept under 150px. This harness
 * had not seen it because it pinned its own header with an inline
 * `flex:none`, so the case could only ever measure a header of the size it
 * chose. The header now carries its height as content and the shell's own
 * flex rules decide, with the measured Spin header as a second case: the
 * panel keeps its floor, the footer stays on screen and the header scrolls
 * inside itself so its last control is still reachable.
 */
const SHEETS = [
  'src/pages/tournament/TournamentDetails.css',
  'src/components/lobby/ArenaLobbyConsole.css',
  'src/components/lobby/MttConsole.css',
  'src/components/lobby/MttSurfaces.css',
  'src/components/lobby/ArenaWorkspace.css',
  'src/pages/tournament/TournamentLobbySmarterDesign.css',
];

const TABS = [
  'Details',
  'Satellites',
  'Blinds',
  'Ranking',
  'Entries',
  'Unions',
  'Tables',
  'Rewards',
  'Bounties',
];

/** The plaque header measured in the render harness (mystery bounty event). */
const HEADER_PX = 312;
/** A running Spin opened from its felt (run 50031564626): notice + header, about 500px. */
const SPIN_HEADER_PX = 440;
const NOTICE_PX = 70;

export function registerTournamentLobbyTabPanelHeightCases() {
  /* Dan, 2026-12-28: "ONE LINE, NEVER STACKED". The real component, drawn as the
     details page draws it (pills) and as the lobby card does (plain words). The
     sets are the longest rule sets production has held, and every label at once,
     which no event has ever had. */
  test('the tournament rule labels stay on one line at every width', async ({ page }) => {
    const { script } = await fixtureBundle({
      entry: 'tests/e2e/support/ruleLabelsFixture.tsx',
      env: {},
    });
    const styles = [
      'src/styles/tournament-lobby-3d.css',
      'src/components/common/OneLineLabels.css',
      'src/components/tournament/details/DetailOverviewTab.css',
    ]
      .map((file) => readFileSync(file, 'utf8'))
      .join('\n');
    await page.setContent(
      `<style>body { margin: 5px auto; padding: 0 5px; box-sizing: border-box; max-width: 600px; } ${styles} .lobby-card-tags { --label-max: 12 }</style><div id="labels"></div>`
    );
    await page.addScriptTag({ content: script });
    const common = ['Rebuy', 'Add-On', 'XMTT', 'BB Ante', 'No Chat'];
    const sunday = [...common, 'Bubble Protection', 'Final Table Deal', 'You Are In'];
    const mystery = [...common, 'Mystery Bounty', 'You Are In'];
    const early = ['Freezeout', 'XMTT', 'BB Ante', 'Bubble Protection', 'Final Table Deal'];
    const everything = [
      ...sunday,
      'Mystery Bounty',
      'Multi-Day',
      'VIP Only',
      'All-In Or Fold',
      'Accelerated',
      'Early Bird +2K',
    ];
    for (const width of [320, 360, 375, 393, 430, 600, 768, 1280]) {
      await page.setViewportSize({ width, height: 400 });
      for (const pill of [true, false]) {
        for (const labels of [common, sunday, mystery, [...early, 'Early Bird +2K'], everything]) {
          await page.evaluate(([words, look]) => window.showRuleLabels(words, look), [
            labels,
            pill,
          ] as [string[], boolean]);
          const read = () =>
            page.evaluate(() => {
              const row = document.querySelector('.one-line-labels')!;
              const labels = Array.from(row.children) as HTMLElement[];
              const box = row.getBoundingClientRect();
              return {
                shown: labels.length,
                lines: new Set(labels.map((l) => Math.round(l.getBoundingClientRect().top))).size,
                over: Math.max(...labels.map((l) => l.getBoundingClientRect().right)) - box.right,
                cut: labels.some((l) => l.scrollWidth > l.clientWidth + 1),
                sideways: document.documentElement.scrollWidth - window.innerWidth,
                px: parseFloat(getComputedStyle(row).fontSize),
              };
            });
          const at = `${width}px ${pill ? 'details' : 'card'} ${labels.length} labels`;
          await expect
            .poll(async () => (await read()).over, { message: at })
            .toBeLessThanOrEqual(1);
          const row = await read();
          expect(row, at).toMatchObject({ shown: labels.length, lines: 1, cut: false });
          expect(row.sideways, at).toBeLessThanOrEqual(0);
          // Readable for every set an event has really had, and the approved size for the common five.
          if (labels !== everything) expect(row.px, at).toBeGreaterThanOrEqual(11);
          if (labels === common && pill && width >= 375)
            expect(row.px, at).toBeGreaterThanOrEqual(15);
        }
      }
    }
  });

  for (const [width, height, header, notice] of [
    [375, 667, HEADER_PX, 0],
    [393, 852, HEADER_PX, 0],
    [1280, 720, HEADER_PX, 0],
    [375, 667, SPIN_HEADER_PX, NOTICE_PX],
    [1280, 720, SPIN_HEADER_PX, NOTICE_PX],
  ] as const) {
    const subject = notice ? ' under a running Spin header and its notice' : '';
    test(`the tournament lobby tab panel keeps real height with nine tabs${subject} at ${width}x${height}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height });
      const styles = SHEETS.map((p) => readFileSync(p, 'utf8')).join('\n');
      await page.setContent(
        `<meta name="viewport" content="width=device-width, initial-scale=1"><style>body{margin:0}${styles}</style>
        <div class="tournament-details console-lobby arena-workspace" data-embedded="true" style="--details-h:${height}px">
          ${notice ? `<div role="status" class="tournament-recovery-notice tournament-recovery-notice--next-game" style="height:${notice}px;box-sizing:border-box"><p>Next game</p></div>` : ''}
          <header class="details-header"><div style="height:${header}px">Event</div><button type="button" class="header-last">Watch</button></header>
          <div class="details-tabs" role="tablist">${TABS.map(
            (label, i) =>
              `<button type="button" role="tab" aria-selected="${i === 0}" class="tab ${i === 0 ? 'active' : ''}">${label}</button>`
          ).join('')}</div>
          <div class="details-content" role="tabpanel"><div style="height:900px">Tab</div></div>
          <div class="details-footer"><button class="btn btn-share">Copy Link</button><button class="btn btn-register">Late Register</button></div>
        </div>`
      );

      const geometry = await page.evaluate(() => {
        const strip = document.querySelector('.details-tabs')!;
        const tabs = [...strip.querySelectorAll<HTMLElement>('.tab')];
        return {
          tops: [...new Set(tabs.map((t) => Math.round(t.getBoundingClientRect().top)))],
          minTabHeight: Math.min(...tabs.map((t) => t.offsetHeight)),
          strip: strip.getBoundingClientRect().height,
          panel: document.querySelector('.details-content')!.getBoundingClientRect().height,
          footerBottom: document.querySelector('.details-footer')!.getBoundingClientRect().bottom,
        };
      });
      expect(
        geometry.tops,
        'every tab sits on one row; a grid of rows eats the panel'
      ).toHaveLength(1);
      expect(geometry.minTabHeight, 'each tab keeps the 44px touch floor').toBeGreaterThanOrEqual(
        44
      );
      expect(geometry.strip, 'the tab rail is one row tall').toBeLessThanOrEqual(64);
      expect(
        geometry.panel,
        'the tab panel must have room to show a tab, on a phone as much as anywhere'
      ).toBeGreaterThanOrEqual(200);
      expect(geometry.footerBottom, 'the footer stays on screen').toBeLessThanOrEqual(height + 0.5);

      /* The header gave way by scrolling, never by clipping: its last control
         can still be brought into view and tapped. */
      const lastControl = await page.locator('.header-last').evaluate((button) => {
        button.scrollIntoView({ block: 'nearest' });
        const rect = button.getBoundingClientRect();
        const host = button.closest('.details-header')!.getBoundingClientRect();
        return (
          rect.top >= host.top - 0.5 &&
          rect.bottom <= host.bottom + 0.5 &&
          document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2) ===
            button
        );
      });
      expect(lastControl, 'the header scrolls to its last control').toBe(true);

      /* Every tab stays reachable: brought into view the way
         TournamentDetails.tsx does it, each one lies whole inside the rail
         and is the thing a tap on it lands on. */
      for (const label of TABS) {
        const reach = await page.getByRole('tab', { name: label, exact: true }).evaluate((tab) => {
          tab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
          const rect = tab.getBoundingClientRect();
          const host = tab.parentElement!.getBoundingClientRect();
          return {
            inside: rect.left >= host.left - 0.5 && rect.right <= host.right + 0.5,
            hittable:
              document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2) ===
              tab,
            pageScrollX: window.scrollX,
          };
        });
        expect(reach.inside && reach.hittable, label).toBe(true);
        expect(reach.pageScrollX, 'bringing a tab into view never scrolls the page').toBe(0);
      }
    });
  }
}
