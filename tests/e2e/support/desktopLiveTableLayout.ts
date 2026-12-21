import { TABLE_ART_MAX_COVER_MS } from '../../../src/hooks/useTableArt';
import { expect, type Page, type TestInfo } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

/**
 * desktopLiveTableLayout.ts - the desktop table, measured on the published
 * client against a live dealing table, after every publish.
 *
 * WHY (2026-12-17)
 *
 * Phones got a live layout check after each publish
 * (mobileLiveTableLayout.ts); desktop did not. Every desktop seat count was
 * proved only against fixtures before merge (the Cobalt matrix in
 * tests/e2e/table-proportions.spec.ts and the every-desktop-ring law), so a
 * regression that only real production data, real art or the real served CSS
 * bundle could show reached players unseen. This reads the same rules from a
 * real table a spectator is watching:
 *
 *   detachedChairs  a chair left its own station sideways; on a full ring
 *                   (7 to 10 seats) a side plate left the painted rail or a cap
 *                   rose off the felt; a cap portrait's painted crown left the
 *                   stage (six-max's crown may clip, Dan 2026-10-26).
 *   boardCovered    a plate, action caption or wager painted over the board
 *                   (over the board cards always; over the whole board area
 *                   on the canonical desktop stage, as the Cobalt matrix does).
 *   coveredStacks   a wager over a stack plate, an action caption, the pot or
 *                   another wager.
 *   portraitOverPlate an opponent's opaque portrait pixels over another
 *                   player's plate.
 *   offScreen       a plate painted outside the window.
 *
 * These are exactly the Cobalt assertions (keep them in step: the law
 * tests/desktop-live-table-layout-after-every-publish.law.test.ts names both
 * files). A live frame is sampled until one is clean or the deadline passes,
 * because chips sweeping into the pot are a transient, not a layout.
 */

export const DESKTOP_LIVE_TABLE_SIZES = [
  { width: 1280, height: 800 },
  { width: 1440, height: 900 },
  { width: 1536, height: 864 },
  { width: 1920, height: 1080 },
] as const;

/** Seat counts a desktop table can deal; each is measured when production deals one. */
export const DESKTOP_LIVE_TABLE_CAPACITIES = [2, 3, 4, 5, 6, 7, 8, 9] as const;

export interface DesktopTableLayout {
  seats: number;
  occupied: number;
  canonicalStage: boolean;
  viewport: { width: number; height: number };
  detachedChairs: string[];
  boardCovered: { seat: string; kind: string; over: string }[];
  coveredStacks: { seat: string; over: string }[];
  portraitOverPlate: { portrait: string; plate: string }[];
  offScreen: string[];
}

export function desktopLayoutViolations(layout: DesktopTableLayout): string[] {
  return [
    ...layout.detachedChairs.map((name) => `chair off its station: ${name}`),
    ...layout.boardCovered.map(({ seat, kind, over }) => `${kind} of ${seat} over the ${over}`),
    ...layout.coveredStacks.map(({ seat, over }) => `wager of ${seat} over ${over}`),
    ...layout.portraitOverPlate.map(
      ({ portrait, plate }) => `portrait of ${portrait} over the plate of ${plate}`
    ),
    ...layout.offScreen.map((name) => `plate outside the window: ${name}`),
  ];
}

/** One frame of the mounted desktop table, measured in the page. */
export async function readDesktopTableLayout(page: Page): Promise<DesktopTableLayout> {
  return page.evaluate(async () => {
    const name = (element: Element | null | undefined) =>
      element?.closest('.seat')?.querySelector('.seat__name')?.textContent?.trim() ||
      element?.closest('.seat')?.getAttribute('data-seat-num') ||
      '?';
    const overlaps = (a: DOMRect, b: DOMRect) =>
      Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 &&
      Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5;
    const visible = (element: Element) => {
      const box = element.getBoundingClientRect();
      return box.width > 0 && box.height > 0 ? box : null;
    };
    const table = document.querySelector<HTMLElement>('.table-page');
    const ringSeats = Number(table?.getAttribute('data-seats') ?? 0);
    const fullRing = ringSeats >= 7;
    const stage = document.querySelector('.table-page__stage--active');
    const felt = document.querySelector('.table-surface')?.getBoundingClientRect();
    const boardArea = document.querySelector('.community-area');
    const boardBox = boardArea ? visible(boardArea) : null;
    const boardCards = [...document.querySelectorAll('.community-cards__card')].flatMap((card) => {
      const box = visible(card);
      return box ? [box] : [];
    });
    const plates = [...document.querySelectorAll('.seat:not(.seat--empty) > .seat__info')].flatMap(
      (plate) => {
        const box = visible(plate);
        return box ? [{ seat: plate.closest('.seat')!, name: name(plate), box }] : [];
      }
    );

    const detachedChairs: string[] = [];
    for (const { seat, box, name: who } of plates) {
      const wrapper = seat.closest<HTMLElement>('.seat-wrapper');
      if (!wrapper || wrapper.matches('.seat-wrapper--hero')) continue;
      const station = wrapper.getBoundingClientRect();
      if (Math.abs(box.left + box.width / 2 - (station.left + station.width / 2)) > box.width / 5) {
        detachedChairs.push(who);
        continue;
      }
      if (!fullRing || !felt) continue;
      if (wrapper.matches('.seat-wrapper--cap')) {
        if (box.top > felt.top + 1) detachedChairs.push(who);
        continue;
      }
      const left = parseFloat(wrapper.style.left) < 50;
      const edge = left ? box.right : box.left;
      if (Math.abs(edge - (left ? felt.left : felt.right)) > box.width / 5)
        detachedChairs.push(who);
    }

    const boardCovered: DesktopTableLayout['boardCovered'] = [];
    for (const element of document.querySelectorAll(
      '.seat:not(.seat--empty) > .seat__info, .seat:not(.seat--empty) > .seat__action, .seat__bet-chips'
    )) {
      const box = visible(element);
      if (!box) continue;
      const kind = element.classList.contains('seat__info')
        ? 'plate'
        : element.classList.contains('seat__action')
          ? 'action caption'
          : 'wager';
      if (boardCards.some((card) => overlaps(box, card)))
        boardCovered.push({ seat: name(element), kind, over: 'board cards' });
      else if (boardBox && (stage || kind === 'wager') && overlaps(box, boardBox))
        boardCovered.push({ seat: name(element), kind, over: 'board' });
    }

    const coveredStacks: DesktopTableLayout['coveredStacks'] = [];
    for (const bet of document.querySelectorAll('.seat__bet-chips')) {
      const box = visible(bet);
      if (!box) continue;
      for (const other of document.querySelectorAll(
        '.seat__info,.seat__action,.pot-display,.seat__bet-chips'
      )) {
        if (other === bet) continue;
        const target = visible(other);
        if (target && overlaps(box, target))
          coveredStacks.push({
            seat: name(bet),
            over: other.classList.contains('seat__info')
              ? `the plate of ${name(other)}`
              : other.classList.contains('seat__action')
                ? `the action caption of ${name(other)}`
                : other.classList.contains('pot-display')
                  ? 'the pot'
                  : `the wager of ${name(other)}`,
          });
      }
    }

    // Opaque portrait pixels, never the transparent image slot. A portrait
    // whose pixels cannot be read is reported, never passed. Cross-origin
    // portraits (e.g. Google OAuth avatars on lh3.googleusercontent.com) are
    // decoded with anonymous CORS when the DOM element was loaded without it.
    const portraitOverPlate: DesktopTableLayout['portraitOverPlate'] = [];
    const decodedBySource = new Map<string, ImageData | null>();
    for (const avatar of document.querySelectorAll<HTMLImageElement>(
      '.seat:not(.seat--empty) .seat__avatar-img'
    )) {
      const owner = avatar.closest('.seat');
      const image = visible(avatar);
      if (!owner || !image || !avatar.naturalWidth) continue;
      const source = avatar.currentSrc || avatar.src;
      let pixels: ImageData | null = decodedBySource.has(source)
        ? (decodedBySource.get(source) ?? null)
        : null;
      if (!decodedBySource.has(source)) {
        try {
          const canvas = document.createElement('canvas');
          canvas.width = avatar.naturalWidth;
          canvas.height = avatar.naturalHeight;
          const context = canvas.getContext('2d', { willReadFrequently: true })!;
          context.drawImage(avatar, 0, 0);
          pixels = context.getImageData(0, 0, canvas.width, canvas.height);
        } catch {
          try {
            const readable = new Image();
            readable.crossOrigin = 'anonymous';
            readable.src = source;
            await readable.decode();
            const canvas = document.createElement('canvas');
            canvas.width = readable.naturalWidth;
            canvas.height = readable.naturalHeight;
            const context = canvas.getContext('2d', { willReadFrequently: true })!;
            context.drawImage(readable, 0, 0);
            pixels = context.getImageData(0, 0, canvas.width, canvas.height);
          } catch {
            pixels = null;
          }
        }
        decodedBySource.set(source, pixels);
      }
      if (!pixels) {
        portraitOverPlate.push({ portrait: name(avatar), plate: 'unreadable portrait pixels' });
        continue;
      }
      const style = getComputedStyle(avatar);
      const scale =
        style.objectFit === 'contain'
          ? Math.min(image.width / pixels.width, image.height / pixels.height)
          : Math.max(image.width / pixels.width, image.height / pixels.height);
      const left = image.left + (image.width - pixels.width * scale) / 2;
      const top =
        image.top +
        (image.height - pixels.height * scale) * (style.objectPosition.endsWith('100%') ? 1 : 0.5);
      if (stage && ringSeats !== 6 && avatar.closest('.seat-wrapper--cap')) {
        const first = pixels.data.findIndex((alpha, index) => index % 4 === 3 && alpha > 12);
        const crown = top + Math.floor(first / (4 * pixels.width)) * scale;
        if (first < 0 || crown < stage.getBoundingClientRect().top - 1)
          detachedChairs.push(`${name(avatar)} (crown outside the stage)`);
      }
      if (owner.matches('.seat--hero')) continue;
      // Non-bust portraits sit inside `.seat__avatar` (`overflow: hidden`,
      // `border-radius: 50%`), so pixels clipped outside `.seat__avatar` never
      // paint over a neighbour's plate.
      const avatarFrame = !avatar.closest('.seat__avatar--bust')
        ? avatar.closest<HTMLElement>('.seat__avatar')
        : null;
      const clipBox =
        avatarFrame && getComputedStyle(avatarFrame).overflow === 'hidden'
          ? avatarFrame.getBoundingClientRect()
          : null;
      const clipRadius =
        clipBox && avatarFrame
          ? parseFloat(getComputedStyle(avatarFrame).borderTopLeftRadius || '0') || 0
          : 0;
      const circularClip =
        clipBox !== null && clipRadius >= Math.min(clipBox.width, clipBox.height) * 0.45;
      for (const plate of plates) {
        if (plate.seat === owner) continue;
        const firstX = Math.max(0, Math.floor((plate.box.left + 0.5 - left) / scale));
        const lastX = Math.min(pixels.width, Math.ceil((plate.box.right - 0.5 - left) / scale));
        const firstY = Math.max(0, Math.floor((plate.box.top + 0.5 - top) / scale));
        const lastY = Math.min(pixels.height, Math.ceil((plate.box.bottom - 0.5 - top) / scale));
        let touches = false;
        for (let y = firstY; y < lastY && !touches; y++)
          for (let x = firstX; x < lastX; x++) {
            const px = left + (x + 0.5) * scale;
            const py = top + (y + 0.5) * scale;
            if (
              clipBox &&
              (px < clipBox.left || px > clipBox.right || py < clipBox.top || py > clipBox.bottom)
            ) {
              continue;
            }
            if (circularClip && clipBox) {
              const rx = clipBox.width / 2;
              const ry = clipBox.height / 2;
              const dx = (px - (clipBox.left + rx)) / (rx || 1);
              const dy = (py - (clipBox.top + ry)) / (ry || 1);
              if (dx * dx + dy * dy > 1) continue;
            }
            if (
              px > plate.box.left + 0.5 &&
              px < plate.box.right - 0.5 &&
              py > plate.box.top + 0.5 &&
              py < plate.box.bottom - 0.5 &&
              pixels.data[(y * pixels.width + x) * 4 + 3] > 12
            ) {
              touches = true;
              break;
            }
          }
        if (touches) portraitOverPlate.push({ portrait: name(avatar), plate: plate.name });
      }
    }

    const offScreen = plates
      .filter(
        ({ box }) =>
          box.left < -0.5 ||
          box.top < -0.5 ||
          box.right > innerWidth + 0.5 ||
          box.bottom > innerHeight + 0.5
      )
      .map(({ name: who }) => who);

    return {
      seats: ringSeats,
      occupied: plates.length,
      canonicalStage: Boolean(stage),
      viewport: { width: innerWidth, height: innerHeight },
      detachedChairs,
      boardCovered,
      coveredStacks,
      portraitOverPlate,
      offScreen,
    };
  });
}

async function attachDesktopProof(testInfo: TestInfo, name: string, body: Buffer, type: string) {
  const path = testInfo.outputPath(`${name}.${type === 'image/png' ? 'png' : 'json'}`);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, body);
  await testInfo.attach(name, { path, contentType: type });
}

async function settle(page: Page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all(
      [...document.querySelectorAll<HTMLImageElement>('.seat__avatar-img')].map((image) =>
        image.decode().catch(() => undefined)
      )
    );
    await new Promise<void>((done) =>
      requestAnimationFrame(() => requestAnimationFrame(() => done()))
    );
  });
}

/**
 * Measure the opened live table at every common desktop size. Throws (red)
 * when no sampled frame at a size is free of every violation.
 */
export async function certifyDesktopLiveTableLayout(
  page: Page,
  testInfo: TestInfo,
  options: { expectedSeats: number; tableId: string }
) {
  const table = page.locator('.table-page:visible').first();
  await expect(table).toBeVisible({ timeout: 30_000 });
  await expect(table.locator('.table-surface')).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('.table-art-cover:visible')).toHaveCount(0, {
    timeout: TABLE_ART_MAX_COVER_MS + 5_000,
  });
  await expect(table).toHaveAttribute('data-seats', String(options.expectedSeats));
  const results: { size: string; layout: DesktopTableLayout; violations: string[] }[] = [];
  for (const size of DESKTOP_LIVE_TABLE_SIZES) {
    const label = `${size.width}x${size.height}`;
    await page.setViewportSize(size);
    await settle(page);
    let last: DesktopTableLayout | null = null;
    await expect
      .poll(
        async () => {
          last = await readDesktopTableLayout(page);
          if (last.occupied < 2) return [`only ${last.occupied} occupied chair painted`];
          return desktopLayoutViolations(last);
        },
        {
          timeout: 15_000,
          intervals: [250, 500, 1_000],
          message: `${options.expectedSeats}-seat live table ${options.tableId} at ${label}: every chair on its station and nothing over the board`,
        }
      )
      .toEqual([]);
    const layout = last as DesktopTableLayout | null;
    results.push({ size: label, layout: layout!, violations: [] });
    await attachDesktopProof(
      testInfo,
      `desktop-live-table-${options.expectedSeats}max-${label}`,
      await page.screenshot(),
      'image/png'
    );
  }
  await attachDesktopProof(
    testInfo,
    `desktop-live-table-${options.expectedSeats}max-measurements`,
    Buffer.from(JSON.stringify({ tableId: options.tableId, results }, null, 2)),
    'application/json'
  );
  console.log(
    'DESKTOP_LIVE_TABLE_LAYOUT',
    JSON.stringify({
      tableId: options.tableId,
      seats: options.expectedSeats,
      sizes: results.length,
    })
  );
}
