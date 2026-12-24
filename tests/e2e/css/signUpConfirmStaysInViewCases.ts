import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';

/**
 * CONFIRM IS IN VIEW THE FIRST TIME THE SIGN UP CARD OPENS (2026-12-24)
 *
 * A player opened Late Register and "gave popup w no option to enter"; he went
 * back, opened it again and the button was there. The whole card scrolled in a
 * box capped to the screen. Focus brought Confirm into view on open, then the
 * artwork arrived late and pushed the plates below the box. The second open had
 * the artwork cached. Measured on the real component in the live #SmarterDesign
 * dress: 0% of Confirm visible on the first open at 1366x625, 1536x730 and
 * 375x553, 100% on the second.
 *
 * This loads the real stylesheets, focuses Confirm the way SignUpHost does, and
 * only then adds the artwork.
 */
const SHEETS = [
  'src/components/console/SpadeConsole.css',
  'src/components/tournament/signUpDialog.css',
];

const SCREENS = [
  { width: 1280, height: 600 },
  { width: 1366, height: 625 },
  { width: 1536, height: 730 },
  { width: 1920, height: 945 },
  { width: 375, height: 553 },
  { width: 844, height: 390 },
];

const row = (label: string, value: string) =>
  `<div class="signup-row"><span class="signup-label">${label}</span><span class="signup-value">${value}</span></div>`;

const CARD = `
  <div class="signup-overlay"><div class="signup-modal" role="dialog" tabindex="-1">
    <div class="sc sc--sd sc--plates sc--crest-spade sc--family-spade signup-console" data-console-skin="smarterdesign">
      <div class="sc__head sc-sd__head sc-sd__head--close"><div class="sc-sd__lettering"><span class="sc__eyebrow sc-sd__eyebrow">Prime Time Free Buy (NLH)</span><h2 class="sc__title sc-sd__title">Late Register</h2></div></div>
      <div class="sc__body sc-sd__body">
        ${row('Tournament', 'Prime Time Free Buy (NLH)')}
        ${row('Entry Fee', 'Free')}
        ${row('Free Buy Ticket', '4 Of 5 Left Today')}
        ${row('Bounty', '1 Chips (PKO)')}
        ${row('Start Time', '12/23/2026, 08:30:00 PM')}
        ${row('Your Balance', '100 Chips')}
        <p class="signup-note signup-note--promo">${'Winnings From Freerolls And Free Buys Pay In Promo Chips. '.repeat(3)}</p>
        <p class="signup-note" id="last-note">Late Entries Cannot Be Unregistered</p>
      </div>
      <div class="sc__foot sc-sd__foot sc-sd__foot--2">
        <button type="button" class="sc-plate sc-sd__plate sc-sd__plate--secondary btn-cancel">Cancel</button>
        <button type="button" class="sc-plate sc-sd__plate sc-sd__plate--primary btn-confirm">Confirm</button>
      </div>
    </div>
  </div></div>`;

export function registerSignUpConfirmStaysInViewCases(): void {
  test.describe('Sign Up keeps Confirm in view when its artwork arrives late', () => {
    for (const screen of SCREENS) {
      test(`${screen.width}x${screen.height}`, async ({ page }) => {
        await page.setViewportSize(screen);
        const css = SHEETS.map((sheet) => readFileSync(sheet, 'utf8')).join('\n');
        await page.setContent(
          `<meta name="viewport" content="width=device-width, initial-scale=1"><style>*{box-sizing:border-box;animation:none!important}body{margin:0}</style><style>${css}</style>${CARD}`
        );
        await page.locator('.btn-confirm').focus();
        await page.locator('.sc__body').evaluate((body) => {
          const art = document.createElement('div');
          art.style.height = '125px';
          body.prepend(art);
        });

        await expect(page.locator('.btn-confirm')).toBeInViewport({ ratio: 0.99 });
        await expect(page.locator('.btn-cancel')).toBeInViewport({ ratio: 0.99 });
        // A real click, so a clipped or covered plate fails here too.
        await page.locator('.btn-confirm').click({ trial: true, timeout: 2000 });

        // Every row is still reachable, and reading them never moves the plates.
        await page.locator('#last-note').scrollIntoViewIfNeeded();
        await expect(page.locator('#last-note')).toBeInViewport();
        await expect(page.locator('.btn-confirm')).toBeInViewport({ ratio: 0.99 });
      });
    }
  });
}
