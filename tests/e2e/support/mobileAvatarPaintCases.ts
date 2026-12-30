import { readDesktopTableLayout, desktopLayoutViolations } from './desktopLiveTableLayout';
import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { AVATAR_CROWN_TOP } from '../../../src/components/table/avatarCrownBounds';
import { readMobileTableLayout, readLiveMobileTableLayout } from './mobileLiveTableLayout';

export function registerMobileAvatarPaintCases() {
  test('live avatar geometry excludes transparent crown but rejects painted board overlap', async ({
    page,
  }) => {
    const avatar = 'https://avatar.fixture/avatars/table/free_penguin@2x.webp?v=1';
    const taintedAvatar = 'https://tainted-avatar.fixture/avatars/table/free_penguin@2x.webp';
    await page.route(avatar, (route) =>
      route.fulfill({
        contentType: 'image/webp',
        body: readFileSync('tests/fixtures/mobile-avatar-geometry/free_penguin@2x.webp'),
      })
    );
    await page.setViewportSize({ width: 599, height: 1065 });
    await page.route('https://avatar.fixture/geometry', (route) =>
      route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><body></body></html>' })
    );
    await page.goto('https://avatar.fixture/geometry');
    await page.setContent(`<style>
      body{margin:0}.table-page{width:599px;height:1065px;position:relative}
      .community-area{position:absolute;left:110px;top:415px;width:378px;height:104px}
      .seat__avatar-img{position:absolute;left:450px;top:516px;width:157px;height:157px;object-fit:contain;object-position:50% 100%}
    </style><div class="table-page"><div class="community-area"></div><div class="seat" data-seat-num="6"><span class="seat__name">Jett69</span><img class="seat__avatar-img" src="https://avatar.fixture/avatars/table/free_penguin@2x.webp?v=1#avatar"></div></div>`);
    await page.locator('img').evaluate((image: HTMLImageElement) => image.decode());
    const measured = await page.locator('img').evaluate((image: HTMLImageElement) => ({
      width: image.naturalWidth,
      height: image.naturalHeight,
    }));
    expect(measured).toEqual({ width: 250, height: 340 });
    // Independent asset measurement: alpha>=16 starts at row27 of340.
    expect(AVATAR_CROWN_TOP['free_penguin@2x.webp']).toBeCloseTo(27 / 340, 5);
    // The raw canvas intersects the board, independently of crown metadata.
    // Decoded transparent pixels must clear with or without that metadata.
    const rawOverlap = await page.evaluate(() => {
      const image = document.querySelector('img')!.getBoundingClientRect();
      const board = document.querySelector('.community-area')!.getBoundingClientRect();
      return (
        image.left < board.right &&
        image.right > board.left &&
        image.top < board.bottom &&
        image.bottom > board.top
      );
    });
    expect(rawOverlap).toBe(true);
    const withoutMetadata = await page.evaluate(readMobileTableLayout, {});
    expect(withoutMetadata.violations).toEqual([]);
    const corrected = await page.evaluate(readMobileTableLayout, AVATAR_CROWN_TOP);
    expect(corrected.violations).toEqual([]);
    // Reproduce the shoulder crop on a 600px WebKit stage. The raw box
    // extends into the board. Moving the same crop inward must still fail.
    await page.locator('img').evaluate((image: HTMLImageElement) => {
      image.style.objectFit = 'cover';
      image.style.clipPath = 'inset(0px max(0%, 26%) 1.36px)';
      image.style.top = '400px';
    });
    expect((await page.evaluate(readMobileTableLayout, {})).violations).toEqual([]);
    await page.locator('img').evaluate((image: HTMLImageElement) => {
      image.style.left = '410px';
    });
    expect((await page.evaluate(readMobileTableLayout, {})).violations).toHaveLength(1);
    await page.locator('img').evaluate((image: HTMLImageElement) => {
      image.style.removeProperty('clip-path');
      image.style.removeProperty('object-fit');
    });
    // Move the actual opaque body into the board, not merely its rectangular
    // crown metadata: the original right-edge pose still had transparent pixels.
    await page.locator('img').evaluate((image: HTMLImageElement) => {
      image.style.left = '300px';
      image.style.top = '400px';
    });
    const collision = await page.evaluate(readMobileTableLayout, AVATAR_CROWN_TOP);
    expect(collision.violations).toHaveLength(1);
    expect(collision.violations[0]).toContain('Player Or Bet Covers Board: seat__avatar-img');
    expect(collision.violations[0]).toContain('"seat":"6"');
    expect(collision.violations[0]).toContain('"painted":');
    expect(collision.violations[0]).toContain('"board":');
    // Unknown pixels still fail closed, even when old crown metadata claims
    // clearance. Playwright adds CORS headers by default, so restrict the origin explicitly.
    await page.route(taintedAvatar, (route) =>
      route.fulfill({
        headers: { 'Access-Control-Allow-Origin': 'https://other.fixture' },
        contentType: 'image/webp',
        body: readFileSync('tests/fixtures/mobile-avatar-geometry/free_penguin@2x.webp'),
      })
    );
    await page.locator('img').evaluate((image: HTMLImageElement, src) => {
      image.style.left = '450px';
      image.style.top = '516px';
      image.src = src;
    }, taintedAvatar);
    await page.locator('img').evaluate((image: HTMLImageElement) => image.decode());
    const tainted = await page.evaluate(readMobileTableLayout, AVATAR_CROWN_TOP);
    expect(tainted.violations).toHaveLength(1);
    expect(tainted.violations[0]).toContain('Player Or Bet Covers Board: seat__avatar-img');
    expect((await readLiveMobileTableLayout(page)).violations).toEqual(tainted.violations);
    // Production profile photos also arrive from public, CORS-enabled CDNs.
    const publicPhoto = 'https://public-photo.fixture/mobile.webp';
    await page.route(publicPhoto, (route) =>
      route.fulfill({
        contentType: 'image/webp',
        headers: { 'Access-Control-Allow-Origin': '*', Vary: 'Origin' },
        body: readFileSync('tests/fixtures/mobile-avatar-geometry/free_penguin@2x.webp'),
      })
    );
    await page.locator('img').evaluate(async (image: HTMLImageElement, src) => {
      image.src = src;
      await image.decode();
    }, publicPhoto);
    const publicFrame = await readLiveMobileTableLayout(page);
    expect(publicFrame.violations).toEqual([]);
    await page.locator('img').evaluate((image: HTMLImageElement) => {
      image.style.left = '300px';
      image.style.top = '400px';
    });
    const publicCollision = await readLiveMobileTableLayout(page);
    expect(publicCollision.violations).toHaveLength(1);
    expect(publicCollision.violations[0]).toContain('Player Or Bet Covers Board: seat__avatar-img');
  });

  test('live desktop reads CORS portraits without changing the displayed image', async ({
    page,
  }) => {
    const photo = 'https://public-photo.fixture/portrait.webp?selected=1';
    const denied = 'https://denied-photo.fixture/portrait.webp';
    const body = readFileSync('tests/fixtures/mobile-avatar-geometry/free_penguin@2x.webp');
    await page.route('https://table.fixture/live', (route) =>
      route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' })
    );
    await page.route(photo, (route) =>
      route.fulfill({
        contentType: 'image/webp',
        headers: { 'Access-Control-Allow-Origin': '*', Vary: 'Origin' },
        body,
      })
    );
    await page.route(denied, (route) =>
      route.fulfill({
        contentType: 'image/webp',
        headers: { 'Access-Control-Allow-Origin': 'https://other.fixture' },
        body,
      })
    );
    await page.goto('https://table.fixture/live');
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.setContent(`<style>
      .table-page{width:100%;height:700px}
      .seat__avatar-img,.seat__info{position:absolute;left:300px;top:300px;width:250px}
      .seat__avatar-img{height:340px;object-fit:contain}
      .seat__info{height:20px}
    </style><div class="table-page" data-seats="9">
      <div class="seat" data-seat-num="1"><img class="seat__avatar-img" src="${denied}" srcset="${photo} 1x"></div>
      <div class="seat" data-seat-num="2"><div class="seat__info"></div></div>
    </div>`);
    const image = page.locator('img');
    await image.evaluate((node: HTMLImageElement) => node.decode());
    // A normal external image taints the canvas even if its server permits
    // anonymous reads. The transparent first 27 rows clear this plate.
    expect(
      await image.evaluate((node: HTMLImageElement) => {
        const ctx = document.createElement('canvas').getContext('2d')!;
        ctx.drawImage(node, 0, 0);
        try {
          ctx.getImageData(0, 0, 1, 1);
          return 'readable';
        } catch (error) {
          return (error as DOMException).name;
        }
      })
    ).toBe('SecurityError');
    expect(desktopLayoutViolations(await readDesktopTableLayout(page))).toEqual([]);
    await page.locator('.seat__info').evaluate((plate: HTMLElement) => {
      plate.style.top = '450px';
    });
    expect((await readDesktopTableLayout(page)).portraitOverPlate).toEqual([
      { portrait: '1', plate: '2' },
    ]);
    expect(
      await image.evaluate((node: HTMLImageElement) => [node.currentSrc, node.crossOrigin])
    ).toEqual([photo, null]);
    // Desktop cover portraits show a commissioned vertical slice. The
    // earlier row must not receive opaque pixels from outside the crop.
    await image.evaluate((node: HTMLImageElement) => {
      node.style.height = '150px';
      node.style.objectFit = 'cover';
      node.style.objectPosition = '50% 14.65%';
    });
    const movePlate = (top: number) =>
      page.locator('.seat__info').evaluate((plate: HTMLElement, y) => {
        plate.style.top = y + 'px';
      }, top);
    await movePlate(275);
    expect(desktopLayoutViolations(await readDesktopTableLayout(page))).toEqual([]);
    await movePlate(315);
    expect((await readDesktopTableLayout(page)).portraitOverPlate).toEqual([
      { portrait: '1', plate: '2' },
    ]);
    await image.evaluate((node: HTMLImageElement) => {
      node.style.objectPosition = '50% 0%';
    });
    await page.locator('.seat__info').evaluate((plate: HTMLElement) => {
      plate.style.top = '300px';
    });
    expect(desktopLayoutViolations(await readDesktopTableLayout(page))).toEqual([]);
    await image.evaluate(async (node: HTMLImageElement) => {
      node.removeAttribute('srcset');
      await node.decode();
    });
    expect(desktopLayoutViolations(await readDesktopTableLayout(page)).join(' ')).toContain(
      'unreadable portrait pixels'
    );
  });
}
