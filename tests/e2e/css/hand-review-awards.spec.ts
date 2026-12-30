import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { handReviewAwardsFixture } from '../helpers/hand-review-awards-fixture.mjs';

for (const viewport of [
  { width: 375, height: 812 },
  { width: 1280, height: 720 },
]) {
  test(`recorded fold awards remain inside Summary and Detail at ${viewport.width}px`, async ({
    page,
  }) => {
    const fixture = process.env.HAND_REVIEW_PREIMAGE
      ? JSON.parse(readFileSync(process.env.HAND_REVIEW_PREIMAGE, 'utf8'))
      : await handReviewAwardsFixture();
    await page.setViewportSize(viewport);
    await page.route('http://hand-review.fixture/**', async (route) => {
      const pathname = new URL(route.request().url()).pathname;
      if (fixture.assets?.[pathname]) return route.fulfill({ body: fixture.assets[pathname] });
      if (pathname === '/')
        return route.fulfill({
          contentType: 'text/html',
          body: '<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div></body></html>',
        });
      try {
        return await route.fulfill({ path: resolve('public', pathname.slice(1)) });
      } catch {
        return route.fulfill({ status: 404, body: '' });
      }
    });
    await page.goto('http://hand-review.fixture/');
    await page.addStyleTag({
      content: `html,body{margin:0;background:#000}*,*::before,*::after{box-sizing:border-box}${fixture.css}`,
    });
    await page.addScriptTag({ content: fixture.javascript });
    await expect(page.getByRole('region', { name: 'Pot Awards', exact: true })).toBeAttached();
    await page.evaluate(() => document.fonts.ready);
    for (const tab of ['Hand Summary', 'Hand Detail']) {
      await page.getByRole('tab', { name: tab, exact: true }).click();
      const result = page.getByRole('region', { name: 'Hand Result' });
      await expect(result).toContainText('No Showdown');
      await expect(result).toContainText('Pot Taken By');
      if (tab === 'Hand Summary') {
        await expect(result.getByRole('region', { name: 'Pot Awards' })).toBeAttached();
      }
      const section = page.getByRole('region', { name: 'Pot Awards', exact: true });
      await expect(
        page.getByRole('img', { name: 'Queen Of Hearts', exact: true }).first()
      ).toBeAttached();
      await expect(
        page.getByRole('img', { name: 'Six Of Hearts', exact: true }).first()
      ).toBeAttached();
      await expect(section).toContainText('Collected 46.62');
      await expect(section).toContainText('Collected 46.63');
      await expect(section).toContainText('Main 46.62');
      await expect(section).toContainText('Main 46.63');
      const cards = page.getByRole('region', { name: 'Your Cards', exact: true }).getByRole('img');
      await expect(cards).toHaveCount(2);
      for (const card of await cards.all()) {
        await expect
          .poll(() =>
            card.evaluate(
              (node) => node instanceof HTMLImageElement && node.complete && node.naturalWidth > 0
            )
          )
          .toBe(true);
      }
      const geometry = await section.evaluate((node) => {
        const frame = node.getBoundingClientRect();
        const rows = [...node.children].slice(1).map((row) => {
          const rect = row.getBoundingClientRect();
          return { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right };
        });
        return {
          top: frame.top,
          bottom: frame.bottom,
          left: frame.left,
          right: frame.right,
          height: frame.height,
          rows,
        };
      });
      expect(geometry.height, `${tab} award section clips its rows`).toBeGreaterThan(100);
      expect(geometry.rows).toHaveLength(2);
      for (const row of geometry.rows) {
        expect(row.top).toBeGreaterThanOrEqual(geometry.top - 1);
        expect(row.bottom).toBeLessThanOrEqual(geometry.bottom + 1);
        expect(row.left).toBeGreaterThanOrEqual(geometry.left - 1);
        expect(row.right).toBeLessThanOrEqual(geometry.right + 1);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        viewport.width
      );
    }
  });
}

/*
 * Real-browser regression gate for the mobile shared hand replayer
 * (PR #12409, PR #12411, and hardening pass 2026-11-29). Runs against the
 * production-built preview served to CSS Beat E2E in both Chromium and WebKit.
 * The v4 payload below intentionally encodes scrambled hole cards (Hero:
 * 7h Ac 6c 10d 9h; Villain: 5c Ah 10c Qs 6h) with a recorded 600x1141 phone
 * table geometry and 6 bust seats so every proportion, pre-sort, stacking,
 * and referral-cookie invariant is proved in painted pixels.
 */
const MOBILE_REPLAY_PLO5_FIXTURE =
  'djR-UExPNX4xLTJ-NH5teDJkNGJ6M34xOlVtRnJaVGN4TUE6Ok9xY2xROnc6Um5Wc2JDQkliM1Z6WlE6M3l0bzpMMkYyWVhSaGNuTXZkR0ZpYkdVdmRtbHdYMk5oZEM1d2JtYzsyOlYyOXZWMjl2OjpVc1NiXTpocDo6OkwyRjJZWFJoY25NdmRHRmliR1V2ZG1sd1gzTjFhWFF1Y0c1bjszOlpHVm5aVzVmT0RVOjo6Ojo6TDJGMllYUmhjbk12ZEdGaWJHVXZkbWx3WDNOb1lXMWhiaTV3Ym1jOzQ6VFdsaFFtRnRZUTo6Ojo6OkwyRjJZWFJoY25NdmRHRmliR1V2ZG1sd1gzUnBaMlZ5TG5CdVp3OzU6ZUZoRFlYQjBZV2x1V0hnOjo6Ojo6TDJGMllYUmhjbk12ZEdGaWJHVXZkbWx3WDNCMWJtc3VjRzVuOzY6UjNKaFkyVkRRblZ6Ojo6Ojo6TDJGMllYUmhjbk12ZEdGaWJHVXZkbWx3WDNOb1lXMWhiaTV3Ym1jfjVTMnMsNkc1aywyUnJzLDFDcnN-ak1HfDJCMXlnNCwxQTF5ZzR-S3x-a3x-M3lvNH4xOjN5dG86OjpSblZzYkNCSWIzVnpaUX5VRXhQTlNBeEx6SWdUV0ZrYm1WemN3fn5-TmpFek5EQXhOVFF-fn5-fmV5SnphMmx1SWpvaVkyeGhjM05wWTE5bmNtVmxiaUlzSW1KaFkydG5jbTkxYm1RaU9pSjNiMjlrWDJ4MWVIVnllU0lzSW1OaGNtUkNZV05ySWpvaVkyeGhjM05wWTE5eVpXUWlMQ0ptWVdObFJHVmpheUk2SW1odmRYTmxMV05zWVhOemFXTWlMQ0p6YUc5M1FYWmhkR0Z5Y3lJNmRISjFaU3dpWm05MWNrTnZiRzl5SWpwMGNuVmxMQ0p0WVhoUWJHRjVaWEp6SWpvMkxDSm5aVzl0WlhSeWVTSTZleUozYVdSMGFDSTZOVEk0TENKb1pXbG5hSFFpT2pjME5Td2ljMlZoZEhNaU9sdGJPVElzTmpkZExGczFNQ3d4TURCZExGczRMRFkzWFN4Yk9Dd3lOVjBzV3pVd0xEVmRMRnM1TWl3eU5WMWRMQ0pzWVhsdmRYUWlPbnNpZHlJNk5qQXdMQ0pvSWpveE1UUXhMakUxTmpJMUxDSjRJam96Tml3aWVTSTZNVE14TGpNME16YzFMQ0ptWld4MFZ5STZOVEk0TENKbVpXeDBTQ0k2TnpRMExqVTNPREV5TlN3aWRtbGxkM0J2Y25RaU9qWXdNSDE5ZlE';

for (const vp of [
  { width: 390, height: 844, minAvatarH: 80, minDealer: 24 },
  { width: 375, height: 667, minAvatarH: 68, minDealer: 20 },
]) {
  test(`mobile shared hand replayer keeps board-sized sorted cards, live avatars, single-line pot, and referral cookie at ${vp.width}x${vp.height}`, async ({
    page,
  }) => {
    const base = process.env.ARENA_BASE_URL;
    test.skip(!base, 'ARENA_BASE_URL preview server not configured');

    await page.route('**/avatars/**', (route) =>
      route.fulfill({ path: resolve('public', 'default-avatar.png') })
    );
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await page.goto(`${base}/replay?h=${MOBILE_REPLAY_PLO5_FIXTURE}&i=6ZKG26U`, {
      waitUntil: 'domcontentloaded',
    });
    await expect(page.locator('.shared-table-stage__surface')).toBeVisible({ timeout: 15000 });

    await checkReplayBadges(page, 6);

    // Frame 0: play cue is visible and topmost at its center (never buried under .table-page).
    const playCueHit = await page.evaluate(() => {
      const cue = document.querySelector('.hr-play-cue');
      if (!cue) return false;
      const r = cue.getBoundingClientRect();
      const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return !!top && (top === cue || cue.contains(top));
    });
    expect(playCueHit, 'Play cue must be topmost clickable target on frame 0').toBe(true);

    // Sender referral link + sp_club_invite cookie + localStorage are attached on landing.
    const referral = await page.evaluate(() => ({
      href: document
        .querySelector('.shared-replay__join a.club-page-key--primary')
        ?.getAttribute('href'),
      sub: document.querySelector('.shared-replay__join-sub')?.textContent?.trim(),
      cookie: document.cookie,
      ls: localStorage.getItem('sp-club-invite'),
    }));
    expect(referral.href).toBe('/i/6ZKG26U');
    expect(referral.sub).toBe('WooWoo Invited You');
    expect(referral.cookie).toMatch(/sp_club_invite=6ZKG26U\.\d+/);
    expect(referral.ls).toContain('"code":"6ZKG26U"');

    // Jump to Showdown and measure painted geometry + pre-sorted card order.
    await page.getByRole('button', { name: /^Showdown$/i }).click();
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect(page.locator('.community-cards__card').first()).toBeVisible();
    await expect(
      page.locator('.seat__cards--opponent.seat__cards--revealed .seat__card').first()
    ).toBeVisible();

    // heroCardDeal starts at 94% scale. Compare the settled board and hand.
    await page
      .locator('.seat__cards--hero .seat__card')
      .first()
      .evaluate(async (el) => {
        await Promise.all(
          el
            .getAnimations()
            .filter((a) => a instanceof CSSAnimation && a.animationName === 'heroCardDeal')
            .map((a) => a.finished)
        );
      });
    const measured = await page.evaluate(() => {
      const stage = document.querySelector('.shared-table-stage')!.getBoundingClientRect();
      const surface = document
        .querySelector('.shared-table-stage__surface')!
        .getBoundingClientRect();
      const rect = (sel: string) => {
        const el = document.querySelector(sel);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return {
          w: r.width,
          h: r.height,
          left: r.left,
          right: r.right,
          top: r.top,
          bottom: r.bottom,
        };
      };
      const cardNames = (sel: string) =>
        Array.from(document.querySelectorAll(sel)).map(
          (el) => el.getAttribute('aria-label') || el.getAttribute('alt') || ''
        );
      const avatars = Array.from(document.querySelectorAll('.seat__avatar-img')).map((el) => {
        const r = el.getBoundingClientRect();
        return {
          h: r.height,
          topGap: r.top - stage.top,
          leftGap: r.left - stage.left,
          rightGap: stage.right - r.right,
        };
      });
      return {
        scrollW: document.documentElement.scrollWidth,
        leftGap: surface.left - stage.left,
        rightGap: stage.right - surface.right,
        board: rect('.community-cards__card'),
        hero: rect('.seat__cards--hero .seat__card'),
        villain: rect('.seat__cards--opponent.seat__cards--revealed .seat__card'),
        dealer: rect('.dealer-button'),
        pot: rect('.pot-display__main'),
        potAmt: rect('.pot-display__amount'),
        avatars,
        heroCards: cardNames('.seat__cards--hero .card-image__img'),
        villainCards: cardNames('.seat__cards--opponent.seat__cards--revealed .card-image__img'),
        boardCards: cardNames('.community-cards__card .card-image__img'),
      };
    });

    expect(measured.scrollW).toBeLessThanOrEqual(vp.width);
    expect(Math.abs(measured.leftGap - measured.rightGap)).toBeLessThanOrEqual(2);
    expect(measured.board).not.toBeNull();
    expect(measured.hero).not.toBeNull();
    expect(measured.villain).not.toBeNull();
    expect(Math.abs(measured.hero!.h - measured.board!.h) / measured.board!.h).toBeLessThanOrEqual(
      0.06
    );
    expect(
      Math.abs(measured.villain!.h - measured.board!.h) / measured.board!.h
    ).toBeLessThanOrEqual(0.06);
    expect(measured.dealer!.w).toBeGreaterThanOrEqual(vp.minDealer);
    expect(measured.pot!.w).toBeGreaterThan(measured.pot!.h * 2);
    expect(measured.potAmt!.h).toBeGreaterThanOrEqual(14);
    expect(measured.potAmt!.h).toBeLessThanOrEqual(28);
    expect(measured.avatars.length).toBe(6);
    for (const a of measured.avatars) {
      expect(a.h).toBeGreaterThanOrEqual(vp.minAvatarH);
      expect(a.topGap).toBeGreaterThanOrEqual(-1);
      expect(a.leftGap).toBeGreaterThanOrEqual(-1);
      expect(a.rightGap).toBeGreaterThanOrEqual(-1);
    }

    // Both Hero and Villain hole cards are rendered pre-sorted high-to-low, while Board keeps deal order.
    expect(measured.heroCards).toEqual([
      'Ace Of Clubs',
      'Ten Of Diamonds',
      'Nine Of Hearts',
      'Seven Of Hearts',
      'Six Of Clubs',
    ]);
    expect(measured.villainCards).toEqual([
      'Ace Of Hearts',
      'Queen Of Spades',
      'Ten Of Clubs',
      'Six Of Hearts',
      'Five Of Clubs',
    ]);
    expect(measured.boardCards).toEqual([
      'Queen Of Diamonds',
      'Five Of Hearts',
      'Three Of Clubs',
      'Four Of Clubs',
      'Queen Of Clubs',
    ]);
  });
}

async function checkReplayBadges(page: import('@playwright/test').Page, count: number) {
  const badges = page.locator('.seat__avatar-wrap > .seat__position-badge');
  await expect(badges).toHaveCount(count - 1);
  const overlaps = await badges.evaluateAll((nodes) => {
    const plates = Array.from(document.querySelectorAll('.seat__info'), (el) =>
      el.getBoundingClientRect()
    );
    return nodes
      .filter((node) => {
        const r = node.getBoundingClientRect();
        const avatar = node
          .closest('.seat')!
          .querySelector('.seat__avatar-img')!
          .getBoundingClientRect();
        const center = avatar.left + avatar.width / 2;
        const halfFace = avatar.height / 4;
        return (
          !r.width ||
          !r.height ||
          (r.left < center + halfFace && r.right > center - halfFace) ||
          plates.some(
            (p) => r.left < p.right && r.right > p.left && r.top < p.bottom && r.bottom > p.top
          )
        );
      })
      .map((node) => node.textContent);
  });
  expect(overlaps).toEqual([]);
}

test('nine-seat replay keeps position badges clear of faces and the two top plates', async ({
  page,
}) => {
  const base = process.env.ARENA_BASE_URL ?? '/hub/club-arena';
  const encode = (name: string) => Buffer.from(name).toString('base64');
  const players = Array.from({ length: 9 }, (_, i) =>
    [
      i + 1,
      encode('Seat ' + (i + 1)),
      'a14',
      '',
      i ? '' : 'hw',
      '',
      '',
      encode('/avatars/table/vip_club25_mantis@2x.webp'),
    ].join(':')
  ).join(';');
  const data = [
    'v4',
    'nlh',
    '1-2',
    '1',
    'm12345',
    players,
    '2S2s,3G5k,4F,5F,6F,7F,8F,9F,1Rgo,2F,3F,1Ugo',
    '',
    '',
    '',
    '8c',
    '1:8c:::',
    encode('Portraits'),
    '',
    '',
    '',
    '',
    'c',
    '',
    '',
    encode(JSON.stringify({ maxPlayers: 9, showAvatars: true })),
  ];
  await page.route('**/avatars/**', (route) =>
    route.fulfill({ path: resolve('public', 'default-avatar.png') })
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(base + '/replay?h=' + Buffer.from(data.join('~')).toString('base64url'), {
    waitUntil: 'domcontentloaded',
  });
  await checkReplayBadges(page, 9);
});

// A v4 shared tournament hand without saved seat coordinates. Two blinds,
// a five-digit raise, then calls around the full ring. No account or game.
test('desktop shared replay leaves every stack readable through a full ring of wagers', async ({
  page,
}) => {
  const base = process.env.ARENA_BASE_URL ?? '/hub/club-arena';
  const money = (chips: number) => (chips * 100).toString(36);
  const encode = (name: string) => Buffer.from(name).toString('base64');
  const players = Array.from({ length: 9 }, (_, i) =>
    [i + 1, encode('Player ' + (i + 1)), money(50000), '', i ? '' : 'h', '', ''].join(':')
  ).join(';');
  const actions = [
    '2S' + money(150),
    '3G' + money(300),
    '4R' + money(34567),
    ...[5, 6, 7, 8, 9, 1].map((n) => n + 'C' + money(34567)),
    '2C' + money(34417),
    '3C' + money(34267),
  ].join(',');
  const hand = Buffer.from(
    [
      'v4',
      'NLH',
      '150-300',
      '1',
      'm12345',
      players,
      actions,
      'ABC|2X,3X,4X',
      '',
      '',
      money(9 * 34567),
      '',
      encode('Layout verification'),
      '',
      '',
      '',
      '',
      't',
      '',
      encode('fixture'),
    ].join('~')
  ).toString('base64url');
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(base + '/replay?h=' + hand, { waitUntil: 'domcontentloaded' });
  await expect(page.locator('.seat__info')).toHaveCount(9);
  for (let count = 1; count <= 9; count++) {
    await page.getByRole('button', { name: 'Next Step', exact: true }).click();
    const bets = page.locator('.seat__bet-chips');
    await expect(bets).toHaveCount(count);
    await expect
      .poll(() =>
        bets.evaluateAll((elements) => {
          const stacks = Array.from(document.querySelectorAll('.seat__info'), (e) =>
            e.getBoundingClientRect()
          );
          return elements
            .filter((e) => {
              const r = e.getBoundingClientRect();
              return (
                !r.width ||
                !r.height ||
                stacks.some(
                  (a) =>
                    a.left < r.right && a.right > r.left && a.top < r.bottom && a.bottom > r.top
                )
              );
            })
            .map((e) => e.closest('.seat')?.getAttribute('data-seat-num'));
        })
      )
      .toEqual([]);
  }
  await expect(page.locator('.cp-amount').filter({ hasText: '34,567' }).first()).toBeVisible();
});
