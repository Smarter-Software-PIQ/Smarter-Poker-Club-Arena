/**
 * Taps a button where a finger would, on a page that is drawn scaled down.
 *
 * On a phone held upright the table page is laid out 600 px wide and shown at
 * about 0.65 (src/hooks/useTableEnvironment.ts). Playwright's `locator.tap()`
 * works out the middle of a button in layout px. Chromium takes that point as
 * layout px. WebKit takes it as screen px and divides it by the scale again, so
 * the tap lands lower and further right than the button, often below the page,
 * and Playwright says that "<html> intercepts pointer events". A finger has no
 * such fault: the same button answers a touch on the place where it is drawn.
 *
 * So on WebKit, at any scale but 1, this finds the button's middle, refuses it
 * if anything else is on top of it there, and touches that place on the screen.
 * Everywhere else it is `locator.tap()`.
 */

/** Where the middle of `element` is on the glass, and whether a touch there reaches it. Runs in the page. */
export function middleOnScreen(element) {
  const box = element.getBoundingClientRect();
  const x = box.left + box.width / 2;
  const y = box.top + box.height / 2;
  const view = window.visualViewport;
  const scale = view?.scale ?? 1;
  const top = document.elementFromPoint(x, y);
  return {
    scale,
    reaches: element.contains(top),
    covered: top
      ? `${top.tagName.toLowerCase()}.${String(top.getAttribute('class') ?? '')}`
      : 'nothing',
    x: (x - (view?.offsetLeft ?? 0)) * scale,
    y: (y - (view?.offsetTop ?? 0)) * scale,
  };
}

/** One finger tap on `button`. Waits as `locator.tap()` does; throws when the button cannot be touched. */
export async function fingerTap(button, { timeout = 30_000 } = {}) {
  const page = button.page();
  const webkit = page.context().browser()?.browserType().name() === 'webkit';
  if (!webkit || (await page.evaluate(() => window.visualViewport?.scale ?? 1)) === 1)
    return button.tap({ timeout });
  const until = Date.now() + timeout;
  await button.waitFor({ state: 'visible', timeout });
  await button.evaluate((element) =>
    element.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  );
  let last;
  for (;;) {
    // At least a second for each look, so the last one can say what is in the way.
    const left = Math.max(1000, until - Date.now());
    const enabled = await button.isEnabled({ timeout: left });
    const at = await button.evaluate(middleOnScreen, undefined, { timeout: left });
    // It stands still when two looks find it in one place. Playwright's own wait counts painted frames,
    // and a busy machine paints this page too seldom for that (CI run 53142345432).
    const still = last !== undefined && last.x === at.x && last.y === at.y;
    last = at;
    if (still && at.reaches && enabled) return page.touchscreen.tap(at.x, at.y);
    if (Date.now() >= until)
      throw new Error(
        !enabled
          ? 'the button is switched off'
          : at.reaches
            ? 'the button never stood still'
            : `a finger on this button touches ${at.covered} instead`
      );
    await page.waitForTimeout(100);
  }
}
