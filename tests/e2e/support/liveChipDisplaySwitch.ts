/**
 * liveChipDisplaySwitch.ts - a real click on a real stack at a live table
 * (Dan 2026-12-25). The pre-merge browser spec
 * (tests/e2e/css/a-click-reaches-every-chip-amount.spec.ts) draws the table
 * itself; only this one has the served bundle, the served styles, a live game
 * repainting the seats and a signed-in account saving the choice.
 */
import { expect, type Page } from '@playwright/test';

export type ChipDisplay = 'BB' | 'Chips';

const STACKS = '.table-page:visible .seat__stack:visible';

/** What each figure prints. A seat with no number yet ("...") says nothing. */
async function displaysShown(page: Page): Promise<ChipDisplay[]> {
  const stacks = await page.locator(STACKS).allInnerTexts();
  return stacks.filter((text) => /\d/.test(text)).map((t) => (/\bBB\s*$/.test(t) ? 'BB' : 'Chips'));
}

/** Every stack on the open table agrees, on `shown` when it is named. */
export async function everyStackAgrees(
  page: Page,
  where: string,
  shown?: ChipDisplay
): Promise<ChipDisplay> {
  let seen: ChipDisplay[] = [];
  await expect
    .poll(
      async () => {
        const all = await displaysShown(page);
        seen = [...new Set(all)];
        return all.length >= 2 && seen.length === 1 && (!shown || seen[0] === shown)
          ? 'agreed'
          : `${all.length} stacks: ${seen.join('+')}`;
      },
      {
        timeout: 45_000,
        intervals: [250, 500, 1_000],
        message: `${where}: every stack in ${shown ?? 'one display'}`,
      }
    )
    .toBe('agreed');
  return seen[0];
}

/** Click a stack: it switches at once, asks nothing (Dan 2026-12-31), and the account keeps it. */
export async function switchByClickingAStack(page: Page, to: ChipDisplay, where: string) {
  const question = page.getByRole('dialog', { name: 'Are You Sure?' });
  const saved = page.waitForResponse(
    (response) =>
      response.request().method() !== 'GET' &&
      response.request().method() !== 'OPTIONS' &&
      /user_table_setting/.test(response.url()),
    { timeout: 30_000 }
  );
  // A click that fails (e.g. a tournament table entering its hourly break so
  // the break overlay covers the stacks, alert 371597) leaves this wait behind;
  // without a handler, its 30 s rejection ends the test before the caller can
  // check whether the table stopped dealing. Awaited below, it still fails when
  // the click landed and the account did not save the choice.
  saved.catch(() => {});
  // Playwright refuses the click when anything else is on top of the stack.
  await page.locator(STACKS).filter({ hasText: /\d/ }).first().click({ timeout: 30_000 });
  await everyStackAgrees(page, where, to);
  await expect(question, `${where}: a click on a stack switches without asking`).toHaveCount(0);
  expect((await saved).ok(), `${where}: the account kept the choice`).toBe(true);
}
