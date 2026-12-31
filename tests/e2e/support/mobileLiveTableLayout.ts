import { TOO_FEW_SEATED } from './cashTableThinned';
import { livePortraitSources, type PortraitSource } from './livePortraitSources';
import { TABLE_ART_MAX_COVER_MS } from '../../../src/hooks/useTableArt';
import { AVATAR_CROWN_TOP } from '../../../src/components/table/avatarCrownBounds';
import {
  NINE_SEAT_PHONE_MIN_LAYOUT_HEIGHT_PX,
  NINE_SEAT_PHONE_RAIL_BUST,
  PHONE_AVATAR_MIN_HEIGHT_PX,
  SIX_SEAT_PHONE_HERO_RATIO,
  SPECTATOR_PHONE_MIN_LAYOUT_HEIGHT_PX,
} from '../../../src/components/table/mobileAvatarSize';
import { expect, type Page, type TestInfo } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

/** A resize clears paint while decoded art and protected rows settle. Two
 * animation frames can still be that baseline, not the published result.
 *
 * Dan 2026-11-18: the proof is ABSOLUTE. For a week every check here asked
 * only "bigger than 1x", which the CSS base alone satisfies, so a deploy that
 * lost the whole enlargement still certified. Every character portrait the
 * table painted must reach the approved height for its ring
 * (src/components/table/mobileAvatarSize.ts), measured in layout px so the
 * same floor holds at every phone width. */
export async function waitForMobileAvatarGrowth(page: Page) {
  await expect
    .poll(
      async () =>
        page
          .locator('.table-page:visible')
          .first()
          .evaluate(
            (table, floors) => {
              const page = table as HTMLElement;
              const supported =
                matchMedia('(min-width: 481px) and (max-width: 768px) and (orientation: portrait)')
                  .matches &&
                ['6', '9'].includes(page.dataset.seats || '') &&
                page.dataset.killEnabled === 'false' &&
                [2, 3, 4, 5, 6].includes(Number(page.dataset.holeCardCount));
              if (!supported) return 'unsupported';
              const scaler = page.querySelector<HTMLElement>('.table-scaler');
              const ratio =
                scaler && scaler.offsetWidth
                  ? scaler.getBoundingClientRect().width / scaler.offsetWidth
                  : 1;
              const nine = page.dataset.seats === '9';
              // The spectator floor holds only where the spectator size fits
              // (mobileAvatarSize.ts SPECTATOR_PHONE_MIN_LAYOUT_HEIGHT_PX); a
              // height-bound phone keeps the six-seat floor, never lower.
              const tallEnough = innerHeight / ratio >= floors.spectatorMinLayoutHeight;
              const watching = page.dataset.hero === 'false' && tallEnough;
              // A full-ring portrait is a fixed share of the felt, and the felt is
              // narrower on a page too short to give it its full width
              // (mobileAvatarSize.ts NINE_SEAT_PHONE_MIN_LAYOUT_HEIGHT_PX). That
              // page keeps its own measured floor: absolute, and only there.
              const nineHeightBound = innerHeight / ratio < floors.nineSeatMinLayoutHeight;
              const painted = Array.from(
                page.querySelectorAll<HTMLElement>('.seat:not(.seat--empty) .seat__avatar--bust')
              ).filter((avatar) => avatar.style.getPropertyValue('--sp-mobile-art-scale'));
              if (!painted.length) return 'no painted portrait';
              const short: string[] = [];
              for (const avatar of painted) {
                const image = avatar.querySelector<HTMLElement>('.seat__avatar-img');
                if (!image) continue;
                const hero = Boolean(avatar.closest('.seat--hero'));
                const floor = nine
                  ? hero
                    ? floors.nineSeatHero
                    : nineHeightBound
                      ? floors.nineSeatOpponentHeightBound
                      : floors.nineSeatOpponent
                  : watching
                    ? floors.sixSeatSpectator
                    : floors.sixSeat;
                // A full-ring chair whose own art is too wide for the rail beside
                // the board takes its own smaller rail size by design; its floor
                // scales with it. Every other chair takes the approved size.
                const ownRail = parseFloat(
                  avatar
                    .closest<HTMLElement>('.seat-wrapper')
                    ?.style.getPropertyValue('--sp-seat-rail-bust') ?? ''
                );
                const allowance = nine
                  ? ownRail > 0
                    ? ownRail / floors.nineSeatRailBust
                    : 1
                  : avatar.closest('.seat-wrapper--hero')
                    ? floors.sixSeatHeroRatio
                    : 1;
                const height = image.getBoundingClientRect().height / ratio;
                if (height + 0.5 < floor * allowance)
                  short.push(
                    `${avatar.closest<HTMLElement>('.seat')?.dataset.seatNum ?? '?'}:${height.toFixed(1)}<${(floor * allowance).toFixed(1)}`
                  );
              }
              return short.length ? `below the approved size: ${short.join(' ')}` : 'ok';
            },
            {
              ...PHONE_AVATAR_MIN_HEIGHT_PX,
              nineSeatRailBust: NINE_SEAT_PHONE_RAIL_BUST,
              sixSeatHeroRatio: SIX_SEAT_PHONE_HERO_RATIO,
              nineSeatMinLayoutHeight: NINE_SEAT_PHONE_MIN_LAYOUT_HEIGHT_PX,
              spectatorMinLayoutHeight: SPECTATOR_PHONE_MIN_LAYOUT_HEIGHT_PX,
            }
          ),
      {
        timeout: 15_000,
        message:
          'Supported live table must paint every character portrait at the approved phone size',
      }
    )
    .toMatch(/^(ok|unsupported)$/);
}

/** JSON reporter bodies are embedded, so retain files for the release artifact too. */
async function attachMobileProof(
  testInfo: TestInfo,
  name: string,
  body: Buffer,
  contentType: string
) {
  const path = testInfo.outputPath(`${name}.${contentType === 'image/png' ? 'png' : 'json'}`);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, body);
  await testInfo.attach(name, { path, contentType });
}

/** Read the deployed table through the isolated spectator's real mobile UI. */
export async function certifyMobileLiveTableLayout(
  page: Page,
  testInfo: TestInfo,
  options: {
    widths?: number[];
    seatChangeToggle?: boolean;
    requireAvatarGrowth?: boolean;
    /** The page holds no seat here: the menu must offer no seat-only row. */
    spectator?: boolean;
  } = {}
) {
  const capacity = await page.locator('.table-page:visible').first().getAttribute('data-seats');
  const proofTag = `mobile-live-table-${capacity || 'unknown'}max`;
  const originalViewport = page.viewportSize();
  let proofFailure: { error: unknown } | undefined;
  const changeViewport = async (size: { width: number; height: number }) => {
    const current = page.viewportSize();
    if (current?.width !== size.width || current.height !== size.height)
      await page.setViewportSize(size);
  };
  try {
    // The dedicated physical-phone cases own the four-width matrix. Keep an
    // existing hand/reconnect witness on its real device and stable canvas.
    for (const width of options.widths || [originalViewport?.width || 393]) {
      if (options.widths || !originalViewport)
        await changeViewport({ width, height: width === 320 ? 568 : 852 });
      // Commit the resize and its observer-driven layout before measuring.
      await page.evaluate(
        () =>
          new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve(null)))
          )
      );
      await expect(page.locator('.table-art-cover:visible')).toHaveCount(0, {
        timeout: TABLE_ART_MAX_COVER_MS + 5000,
      });
      await page.locator('.table-page:visible .seat__avatar-img').evaluateAll(async (images) => {
        await Promise.all(
          images.map(async (image) => {
            if (!(image instanceof HTMLImageElement) || !image.getBoundingClientRect().width)
              return;
            image.loading = 'eager';
            await image.decode();
            if (!image.naturalWidth) throw new Error('Avatar did not decode before geometry proof');
          })
        );
      });
      if (options.requireAvatarGrowth) await waitForMobileAvatarGrowth(page);
      // Record the checked frame. A second read can capture an entirely
      // different hand, including cards in flight from the dealer.
      let measured!: Awaited<ReturnType<typeof readLiveMobileTableLayout>>;
      await expect
        .poll(
          async () => {
            measured = await readLiveMobileTableLayout(page);
            return measured.violations;
          },
          {
            timeout: 10_000,
            message: `${width}px live mobile table containment`,
          }
        )
        .toEqual([])
        .catch(async (error) => {
          const failed = measured ?? (await readLiveMobileTableLayout(page));
          console.log(`MOBILE_LIVE_TABLE_LAYOUT_FAILED ${JSON.stringify(failed)}`);
          await attachMobileProof(
            testInfo,
            `${proofTag}-${width}-failure-measurements`,
            Buffer.from(JSON.stringify(failed)),
            'application/json'
          );
          throw error;
        });
      expect(measured.occupied, TOO_FEW_SEATED).toBeGreaterThanOrEqual(2);
      console.log(`MOBILE_LIVE_TABLE_LAYOUT ${JSON.stringify(measured)}`);
      await attachMobileProof(
        testInfo,
        `${proofTag}-${width}`,
        await page.screenshot(),
        'image/png'
      );
      await attachMobileProof(
        testInfo,
        `${proofTag}-${width}-measurements`,
        Buffer.from(JSON.stringify(measured)),
        'application/json'
      );
    }
    if (options.seatChangeToggle === false) return;
    const menu = page.getByRole('button', { name: 'Table Menu', exact: true });
    await menu.click();
    /* SEAT CHANGE IS EITHER A SWITCH OR SAYS WHY IT IS NOT (2026-11-15). A
       Lightning game withholds seat change on purpose (#10818), and this proof
       used to demand the switch at whatever occupied table production was
       running, so it failed whenever that table was a Lightning game. The row
       is now there either way: a switch at a Classic table, a disabled row
       naming Lightning at a Lightning table. Both are proved. */
    const toggle = page.getByRole('menuitemcheckbox', { name: /^Seat Change/ });
    const offInLightning = page.getByRole('menuitem', {
      name: 'Seat Change Off In Lightning',
      exact: true,
    });
    await expect(toggle.or(offInLightning)).toBeVisible();
    if (await toggle.count()) {
      await expect(toggle).toHaveAttribute('aria-checked', 'true');
      await toggle.click();
      /* A SWITCH LEAVES THE MENU OPEN (2026-11-14, #10924). This used to press
         the hamburger again after every switch, because every row closed the
         menu. With the menu still open that second press CLOSED it, and the
         read of the switch below found nothing. The switch is read where the
         player now sees it change: in the open menu. */
      await expect(toggle).toHaveAttribute('aria-checked', 'false');
      await expect(page.locator('.cch-seat-change-control:visible')).toHaveCount(0);
      await toggle.click();
      await expect(toggle).toHaveAttribute('aria-checked', 'true');
    } else {
      await expect(offInLightning).toBeDisabled();
    }
    if (options.spectator) {
      /* A spectator holds no seat, so the menu offers nothing that acts on
         one (#10947). Leave Table stays: it is how a spectator closes it. */
      for (const label of ['Sit Out', 'Stand Up Next Big Blind', 'Leave Table Next Hand']) {
        await expect(page.getByRole('menuitem', { name: label, exact: true })).toHaveCount(0);
      }
      await expect(page.getByRole('menuitemcheckbox', { name: /^Stand Up Next/ })).toHaveCount(0);
      await expect(page.getByRole('menuitem', { name: 'Leave Table', exact: true })).toBeVisible();
    }
    /* THE SOUNDS SWITCH ANSWERS THE PRESS, AT A REAL TABLE (owner report
       2026-11-14: "THE SOUNDS BUTTON ... SILENTLY FAIL"). Flipped and flipped
       back, so the account leaves with the preference it arrived with. */
    const sounds = page.getByRole('menuitemcheckbox', { name: /^Sounds/ });
    const soundWas = (await sounds.getAttribute('aria-checked')) === 'true';
    await sounds.click();
    await expect(sounds).toHaveAttribute('aria-checked', String(!soundWas));
    await sounds.click();
    await expect(sounds).toHaveAttribute('aria-checked', String(soundWas));
    await attachMobileProof(
      testInfo,
      `${proofTag}-seat-change-toggle`,
      await page.screenshot(),
      'image/png'
    );
    /* And a row that opens something closes the menu and opens it. */
    await verifyTableRulesFromMenu(page);
    await page.keyboard.press('Escape');
  } catch (error) {
    proofFailure = { error };
  }
  if (originalViewport && !page.isClosed()) {
    try {
      await changeViewport(originalViewport);
    } catch (error) {
      if (!proofFailure) throw error;
      testInfo.annotations.push({
        type: 'viewport restoration failed',
        description: String(error),
      });
    }
  }
  if (proofFailure) throw proofFailure.error;
}

/** Observe real payouts during the existing hand/reconnect case; never inject a hand. */
export async function installMobileAwardJournal(page: Page) {
  await page.evaluate(() => {
    const evidence = {
      landings: [] as Array<{
        distance: number;
        recipient: string;
        targetProvenance?: 'live-recipient' | 'departed-recipient';
      }>,
      violations: [] as string[],
      multiBoardSamples: 0,
    };
    const seen = new Set<string>();
    const active = new Map<
      string,
      { chip: HTMLElement; recipient: string; distance: number | null }
    >();
    const targets = new Map<
      string,
      {
        node: HTMLElement;
        recipient: string;
        table: Element | null;
        hand: string | null;
        rect: DOMRect;
      }
    >();
    let frame = 0;
    let stopped = false;
    const inspect = () => {
      for (const chip of document.querySelectorAll<HTMLElement>('[data-chip-recipient]')) {
        const id = chip.dataset.chipFlight ?? '';
        if (!id) continue;
        const recipient = chip.dataset.chipRecipient ?? '';
        const flight = active.get(id) ?? { chip, recipient, distance: null };
        active.set(id, flight);
        const table = chip.closest('.table-page');
        const hand = table?.querySelector('.table-brand__hand')?.textContent ?? null;
        const seat = Array.from(
          (table ?? document).querySelectorAll<HTMLElement>('[data-player-id]')
        ).find((node) => node.dataset.playerId === recipient);
        let target = seat?.querySelector('.seat__info')?.getBoundingClientRect();
        let targetProvenance: 'live-recipient' | 'departed-recipient' = 'live-recipient';
        if (seat) {
          // A hidden/replacement seat cannot borrow an earlier visible target.
          if (target?.width && target.height)
            targets.set(id, { node: seat, recipient, table, hand, rect: target });
          else targets.delete(id);
        } else {
          const previous = targets.get(id);
          // A winner may leave after the award while its existing flight ends.
          // Retain only this flight's actual observed recipient in this hand;
          // an explicit landing must still reach that position within 2px.
          if (
            previous &&
            previous.recipient === recipient &&
            previous.table === table &&
            previous.hand === hand &&
            !previous.node.isConnected &&
            chip.dataset.chipPhase === 'landed'
          ) {
            target = previous.rect;
            targetProvenance = 'departed-recipient';
          }
        }
        if (!target || !target.width || !target.height) {
          flight.distance = null;
          if (chip.dataset.chipPhase === 'landed' && !seen.has(id)) {
            seen.add(id);
            evidence.violations.push('Payout Has No Rendered Recipient');
          }
          continue;
        }
        const actual = chip.getBoundingClientRect();
        const distance = Math.hypot(
          actual.left + actual.width / 2 - target.left - target.width / 2,
          actual.top + actual.height / 2 - target.top - target.height / 2
        );
        flight.distance = distance;
        // Keep the explicit endpoint witness, and also retain the last visible
        // position when a short-lived state attribute was not observed.
        if (!seen.has(id) && chip.dataset.chipPhase === 'landed') {
          seen.add(id);
          evidence.landings.push({ distance, recipient, targetProvenance });
          if (distance > 2) evidence.violations.push('Payout Missed Its Rendered Recipient');
        }
      }
      for (const [id, flight] of active) {
        if (flight.chip.isConnected) continue;
        active.delete(id);
        targets.delete(id);
        // An explicit endpoint witness completes this flight. Later seat
        // reflow cannot turn its recorded landing into a pre-arrival removal.
        if (seen.has(id)) continue;
        if (flight.distance === null || flight.distance > 2) {
          evidence.violations.push('Payout Disappeared Before Reaching Its Recipient');
        } else if (!seen.has(id)) {
          evidence.landings.push({ distance: flight.distance, recipient: flight.recipient });
        }
        seen.add(id);
      }
      for (const run of document.querySelectorAll('.community-area__run')) {
        if (!run.querySelector('.community-area__run-winner')) continue;
        evidence.multiBoardSamples++;
        if (
          run.querySelectorAll('.community-cards__card').length < 5 ||
          run.querySelector('.card-squeeze-host[data-rs-animating="true"]')
        )
          evidence.violations.push('Run Award Appeared Before Its River Finished');
      }
      if (!stopped && active.size && !frame) {
        frame = requestAnimationFrame(() => {
          frame = 0;
          inspect();
        });
      }
    };
    const observer = new MutationObserver(inspect);
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['data-chip-phase', 'data-rs-animating'],
    });
    (window as any).__mobileAwardJournal = {
      evidence,
      stop: () => {
        stopped = true;
        if (frame) cancelAnimationFrame(frame);
        frame = 0;
        inspect();
        observer.disconnect();
        return evidence;
      },
    };
  });
}
export async function certifyMobileAwardJournal(page: Page, testInfo: TestInfo) {
  const evidence = await page.evaluate(() => (window as any).__mobileAwardJournal.stop());
  console.log(`MOBILE_LIVE_PAYOUT_PROOF ${JSON.stringify(evidence)}`);
  await attachMobileProof(
    testInfo,
    'mobile-live-table-payout-measurements',
    Buffer.from(JSON.stringify(evidence)),
    'application/json'
  );
  expect(evidence.violations, 'Actual mobile payout and river ordering').toEqual([]);
  expect(evidence.landings.length, 'Live proof requires an actual payout landing').toBeGreaterThan(
    0
  );
}

type Crowns = Readonly<Record<string, number>>;

export async function readLiveMobileTableLayout(page: Page) {
  const portraits = await livePortraitSources(page);
  return page
    .evaluate(readMobileTableLayout, [AVATAR_CROWN_TOP, portraits] satisfies [
      Crowns,
      typeof portraits,
    ])
    .finally(() => portraits.dispose());
}

/** Shared by production proof and the real-asset geometry regression. */
export function readMobileTableLayout(input: Crowns | [Crowns, PortraitSource]) {
  const crowns = Array.isArray(input) ? input[0] : input;
  const portraitSource = Array.isArray(input) ? input[1] : undefined;
  const table = Array.from(document.querySelectorAll<HTMLElement>('.table-page')).find(
    (element) => element.getBoundingClientRect().width > 0
  );
  if (!table) return { violations: ['Missing Table'], occupied: 0 };
  const box = (element: Element) => element.getBoundingClientRect();
  const visible = (element: Element) => box(element).width > 0 && box(element).height > 0;
  const intersects = (a: DOMRect, b: DOMRect) =>
    a.left < b.right - 0.5 &&
    a.right > b.left + 0.5 &&
    a.top < b.bottom - 0.5 &&
    a.bottom > b.top + 0.5;
  const plates = Array.from(table.querySelectorAll('.seat__info')).filter(visible);
  const protectedNodes = Array.from(
    table.querySelectorAll(
      '.community-area, .pot-display, .table-brand, .seat__info, .seat__bet-chips, .seat__strength, .dealer-button, .action-panel'
    )
  ).filter(visible);
  const cards = Array.from(table.querySelectorAll('.seat__cards .seat__card')).filter(visible);
  const violations: string[] = [];
  const restingCollectionEndpoints: Array<{
    seat: string | null;
    target: 'pot-pile' | 'pot-area';
    projected: { x: number; y: number };
    expected: { x: number; y: number };
    distance: number;
  }> = [];
  let crownProof: {
    gap: number;
    maximumGap: number;
    scale: number;
    cardWidth: number;
    chromeBottom: number;
    plateTop: number | null;
  } | null = null;
  // EVERY PLAYER IN HIS OWN CHAIR (Dan 2026-11-05: Mongo's BigWade drawn below
  // Cali_Duncan; Danimal's right-hand chairs drawn on top of the left-hand
  // ones). Seat numbers run clockwise round the ring and rotating for the hero
  // never changes that, so the chairs as DRAWN (nudges included) must run
  // clockwise in seat order from wherever the ring starts, and no two chairs
  // may be drawn on one spot. Empty chairs and the hero's count.
  const chairs = Array.from(table.querySelectorAll<HTMLElement>('.seat[data-seat-num]'))
    .filter(visible)
    .map((seat) => {
      const r = box(seat);
      return { n: Number(seat.dataset.seatNum), x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })
    .filter((chair) => Number.isFinite(chair.n));
  const ring = table.querySelector('.table-scaler');
  if (ring && chairs.length >= 3) {
    const r = box(ring);
    const cx = r.left + r.width / 2,
      cy = r.top + r.height / 2;
    const order = [...chairs]
      .sort((a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx))
      .map((chair) => chair.n);
    const descents = order.filter((n, i) => n < order[(i + order.length - 1) % order.length]);
    if (descents.length !== 1)
      violations.push(`Chairs Drawn Out Of Seat Order ${JSON.stringify(order)}`);
    for (const a of chairs)
      for (const b of chairs)
        if (a.n < b.n && Math.hypot(a.x - b.x, a.y - b.y) < 24)
          violations.push(`Chairs ${a.n} And ${b.n} Drawn On One Spot`);
  }
  if (
    table.dataset.seats === '9' &&
    matchMedia('(min-width: 481px) and (max-width: 640px) and (orientation: portrait)').matches
  ) {
    const surface = table.querySelector('.table-surface');
    if (surface && visible(surface)) {
      const f = box(surface),
        radius = f.width / 2;
      for (const chip of table.querySelectorAll('.seat__bet-chips,.pot-display__pile--pot')) {
        if (!visible(chip)) continue;
        const r = box(chip);
        const clear = [r.left, r.right].every((x) =>
          [r.top, r.bottom].every(
            (y) =>
              Math.hypot(
                x - (f.left + radius),
                y - Math.max(f.top + radius, Math.min(f.bottom - radius, y))
              ) <=
              radius - 7.5
          )
        );
        let clearsGold = true;
        if (ring && table.dataset.feltTheme === 'classic_green') {
          const art = box(ring);
          const x = Math.max(
            302.5 - ((r.left - art.left) * 605) / art.width,
            ((r.right - art.left) * 605) / art.width - 302.5
          );
          const y = Math.max(
            275 - ((r.top - art.top) * 1000) / art.height,
            ((r.bottom - art.top) * 1000) / art.height - 725,
            0
          );
          clearsGold = (x / 200.5) ** 2 + (y / 186) ** 2 < 1;
        }
        if (!clear || !clearsGold) violations.push('Nine-Max Chips Encroach On Rail');
      }
    }
    // Record the endpoint encoded on actual resting wagers. An already moving
    // stack cannot supply its resting origin. A hand without wagers contributes
    // no endpoint evidence.
    const pile = table.querySelector('.pot-display__pile--pot');
    const pot = pile ?? table.querySelector('.pot-area');
    if (ring instanceof HTMLElement && pot && visible(pot) && ring.offsetWidth) {
      const scale = box(ring).width / ring.offsetWidth;
      const target = box(pot);
      const expected = { x: target.left + target.width / 2, y: target.top + target.height / 2 };
      for (const bet of table.querySelectorAll<HTMLElement>('.seat__bet-chips')) {
        const stack = bet.querySelector('.cp-stacks');
        if (
          !stack ||
          !visible(stack) ||
          stack.getAnimations().some((a) => a.playState === 'running')
        )
          continue;
        const from = box(stack);
        const style = getComputedStyle(bet);
        const dx = parseFloat(style.getPropertyValue('--collect-dx'));
        const dy = parseFloat(style.getPropertyValue('--collect-dy'));
        if (!Number.isFinite(dx) || !Number.isFinite(dy)) {
          violations.push('Nine-Max Resting Wager Missing Collection Offset');
          continue;
        }
        const projected = {
          x: from.left + from.width / 2 + dx * scale,
          y: from.top + from.height / 2 + dy * scale,
        };
        const distance = Math.hypot(projected.x - expected.x, projected.y - expected.y);
        restingCollectionEndpoints.push({
          seat: bet.closest('.seat')?.getAttribute('data-seat-num') ?? null,
          target: pile ? 'pot-pile' : 'pot-area',
          projected,
          expected,
          distance,
        });
        if (distance > 2) violations.push('Nine-Max Resting Wager Collection Misses Pot');
      }
    }
    const heroAvatar = table.querySelector<HTMLElement>('.seat--hero .seat__avatar');
    if (heroAvatar && ring instanceof HTMLElement && ring.offsetWidth) {
      const base = Math.min(124, Math.max(50, ring.offsetWidth * 0.158));
      if (parseFloat(getComputedStyle(heroAvatar).height) < (base * 4) / 3 - 1)
        violations.push('Nine-Max Hero Avatar Below Full Diameter');
    }
    for (const wrapper of table.querySelectorAll('.seat-wrapper:not(.seat-wrapper--hero)')) {
      const seat = wrapper.querySelector<HTMLElement>('.seat:not(.seat--empty)');
      if (!seat || !visible(seat) || !visible(wrapper)) continue;
      const cap = wrapper.matches('.seat-wrapper--cap,.seat-wrapper--top');
      if (ring && cap) {
        const plate = seat.querySelector('.seat__info');
        if (plate && visible(plate)) {
          const chassis = box(ring),
            label = box(plate);
          const centre = (label.top + label.height / 2 - chassis.top) / chassis.height;
          if (centre < 0.045 || centre > 0.08)
            violations.push(`Chair ${seat.dataset.seatNum} Misses Nine-Max Top Rail`);
        }
      }
      const anchor = box(wrapper);
      const pod = box(seat);
      const art = table.querySelector('.table-art');
      if (!cap && art && visible(art)) {
        const skin = box(art);
        const x = (pod.left + pod.width / 2 - skin.left) / skin.width;
        const y = (pod.top + pod.height / 2 - skin.top) / skin.height;
        // The outer edge at the lower shoulder is farther in than the
        // straight side. Compare with the actual painted chassis bounds.
        const inset = Math.min(x, 1 - x);
        if (inset < (y > 0.75 ? 0.065 : 0.033) - 1 / skin.width || inset > 0.16)
          violations.push(`Chair ${seat.dataset.seatNum} Outside Painted Nine-Max Rail`);
      }
      const dx = pod.left + pod.width / 2 - (anchor.left + anchor.width / 2);
      const dy = pod.top + pod.height / 2 - (anchor.top + anchor.height / 2);
      if (Math.abs(dx) > 2 || (!cap && Math.abs(dy) > 2))
        violations.push(`Chair ${seat.dataset.seatNum} Left Its Nine-Max Rail Anchor`);
    }
  }
  // EVERY TOP CHAIR STANDS ON THE RAIL (Dan 2026-11-22: "THEY MUST 100% OF THE
  // TIME BE ON THE RAIL AND NEVER ON TOP OF THE TABLE OR OVERLAPPING THE FELT
  // ... THE ACTION BAR BEING LAYER 1 AND THE AVATAR LAYER 2"). On the phone
  // layout (481-640px wide, portrait), every ring and every top chair, cash
  // or tournament, seated or watched: the plate rests on the chair's own rail
  // station (the nine-seat phone ring keeps its plates centred on it, never
  // past the felt), neither the plate nor the portrait reaches the felt window,
  // the tab bar and the jackpot plaque paint above the portrait, and nothing
  // covers the jackpot plaque. src/components/table/topChairRail.ts.
  // 481-640px portrait: the phone layout every phone uses (topChairRailViewport).
  const railViewport = innerWidth > 480 && innerWidth <= 640 && innerHeight > innerWidth;
  if (railViewport) {
    const chassisNode = table.querySelector('.table-scaler');
    const feltNode = table.querySelector('.table-surface');
    const header = document.querySelector('.multi-table-page__tab-bar-wrapper');
    const jackpots = Array.from(table.querySelectorAll('.bbj-widget, .bbj-mini-plate')).filter(
      visible
    );
    const centred =
      table.dataset.seats === '9' &&
      innerWidth > 480 &&
      innerWidth <= 640 &&
      innerHeight > innerWidth;
    for (const wrapper of table.querySelectorAll<HTMLElement>(
      '.seat-wrapper--cap:not(.seat-wrapper--hero),.seat-wrapper--top:not(.seat-wrapper--hero)'
    )) {
      const seat = wrapper.querySelector<HTMLElement>('.seat:not(.seat--empty)');
      const plate = seat?.querySelector(':scope > .seat__info');
      if (!seat || !plate || !visible(plate) || !chassisNode || !feltNode || !visible(feltNode))
        continue;
      const name = `Top Seat ${seat.dataset.seatNum ?? '?'}`;
      const chassis = box(chassisNode),
        felt = box(feltNode),
        label = box(plate);
      const station = chassis.top + (chassis.height * parseFloat(wrapper.style.top)) / 100;
      if (!(station < felt.top)) violations.push(`${name} Station Is Not On The Rail`);
      const rest = centred ? Math.min(station + label.height / 2, felt.top) : station;
      if (Math.abs(label.bottom - rest) > 1.5)
        violations.push(
          `${name} Plate Left Its Rail Station By ${(label.bottom - rest).toFixed(1)}px`
        );
      if (label.bottom > felt.top + 0.5) violations.push(`${name} Plate Over The Felt`);
      for (const jackpot of jackpots)
        if (intersects(label, box(jackpot))) violations.push(`${name} Plate Covers The Jackpot`);
      const portrait = seat.querySelector('.seat__avatar-img');
      if (portrait && visible(portrait)) {
        const art = box(portrait);
        if (art.bottom > felt.top + 0.5) violations.push(`${name} Portrait Over The Felt`);
        // Where the portrait reaches up behind the jackpot plaque, the plaque
        // is what is drawn there: the portrait never covers the jackpot.
        for (const jackpot of jackpots) {
          const j = box(jackpot);
          if (!intersects(art, j)) continue;
          const x = (Math.max(art.left, j.left) + Math.min(art.right, j.right)) / 2;
          const y = (Math.max(art.top, j.top) + Math.min(art.bottom, j.bottom)) / 2;
          const hit = document.elementFromPoint(x, y);
          if (!hit || !jackpot.contains(hit))
            violations.push(`${name} Portrait Covers The Jackpot`);
        }
        if (header && visible(header) && header.parentElement) {
          // Paint order where the two meet: the bar and the branch holding the
          // portrait are siblings under the bar's parent.
          let branch: Element | null = portrait;
          while (branch && branch.parentElement !== header.parentElement)
            branch = branch.parentElement;
          const layer = (element: Element) => parseInt(getComputedStyle(element).zIndex, 10) || 0;
          if (!branch || layer(header) <= layer(branch))
            violations.push(`${name} Portrait Is Not Under The Tab Bar`);
          const bar = getComputedStyle(header)
            .backgroundColor.match(/[\d.]+/g)
            ?.map(Number);
          if (!bar || (bar.length > 3 && bar[3] < 1))
            violations.push('Tab Bar Does Not Hide A Portrait Behind It');
        }
      }
    }
  }
  const footerControls = Array.from(
    table.querySelectorAll('.waitlist-cta, .action-panel, .pre-action-bar')
  ).filter(visible);
  for (const wrap of table.querySelectorAll(
    '.seat--folded > .seat__avatar-wrap:has(.seat__avatar--bust)'
  )) {
    if (
      visible(wrap) &&
      (getComputedStyle(wrap).filter !== 'none' ||
        getComputedStyle(wrap).opacity !== '1' ||
        (matchMedia('(max-width: 768px) and (orientation: portrait)').matches &&
          (getComputedStyle(wrap.parentElement!).filter !== 'none' ||
            getComputedStyle(wrap.parentElement!).opacity !== '1')))
    )
      violations.push('Folded Portrait Has A Clipping Compositing Group');
  }
  for (const seat of table.querySelectorAll('.seat-wrapper--spot .seat:has(.seat__avatar--bust)')) {
    if (visible(seat) && getComputedStyle(seat).filter !== 'none')
      violations.push('Acting Portrait Has A Clipping Compositing Group');
  }
  if (matchMedia('(max-width: 768px) and (orientation: portrait)').matches) {
    for (const seat of table.querySelectorAll('.seat:has(.seat__avatar--bust)')) {
      const wrapper = seat.closest('.seat-wrapper');
      if (
        !table.classList.contains('table-page--winner-flash') &&
        !wrapper?.classList.contains('seat-wrapper--dim')
      )
        continue;
      const avatar = seat.querySelector('.seat__avatar--bust')!;
      const parents = [wrapper, seat, avatar.parentElement!, avatar].filter(Boolean) as Element[];
      if (
        visible(avatar) &&
        parents.some((element) => {
          const style = getComputedStyle(element);
          return style.filter !== 'none' || style.opacity !== '1';
        })
      )
        violations.push('Celebration Or Dim Portrait Has A Clipping Compositing Group');
    }

    for (const seat of table.querySelectorAll(
      '.seat:is(.seat--away, .seat--sitting_out):has(.seat__avatar--bust)'
    )) {
      const avatar = seat.querySelector('.seat__avatar--bust')!;
      if (
        visible(avatar) &&
        [seat, avatar.parentElement!, avatar].some((element) => {
          const style = getComputedStyle(element);
          return style.filter !== 'none' || style.opacity !== '1';
        })
      )
        violations.push('Inactive Portrait Has A Clipping Compositing Group');
    }
  }
  // This is the enlarged phone-canvas contract, exercised at every physical
  // phone width by production. Legacy raw-width fixtures use another caption
  // layout and retain their existing containment/board/card checks.
  if (
    matchMedia('(min-width: 481px) and (max-width: 640px) and (orientation: portrait)').matches &&
    ['6', '9'].includes(table.dataset.seats || '')
  ) {
    for (const action of table.querySelectorAll('.seat > .seat__action')) {
      if (!visible(action)) continue;
      const caption = box(action);
      const header = document.querySelector('.multi-table-page__tab-bar-wrapper');
      if (caption.top < (header ? box(header).bottom : 0) - 0.5 || caption.bottom > innerHeight + 1)
        violations.push('Action Caption Outside Playable Viewport');
      for (const protectedNode of [
        ...cards,
        ...plates,
        ...table.querySelectorAll('.chat-collapsed,.mtp-lobby-btn'),
      ])
        if (intersects(box(action), box(protectedNode)))
          violations.push(`Action Caption Covers ${protectedNode.className}`);
    }
  }
  for (const plate of plates) {
    const rect = box(plate);
    for (const control of footerControls)
      if (intersects(rect, box(control)))
        violations.push('Player Plate Covered By Bottom Controls');
    if (rect.width > innerWidth * 0.3 || rect.left < -1 || rect.right > innerWidth + 1)
      violations.push('Player Plate Outside Its Mobile Lane');
  }
  for (const card of cards) {
    const rect = box(card);
    if (
      rect.left < -1 ||
      rect.right > innerWidth + 1 ||
      rect.top < -1 ||
      rect.bottom > innerHeight + 1
    )
      violations.push('Card Outside Viewport');
    for (const node of protectedNodes)
      if (intersects(rect, box(node))) violations.push(`Card Covers ${node.className}`);
  }
  const markers = Array.from(table.querySelectorAll('.seat__allin-puck')).filter(visible);
  if (table.querySelector('.seat__action--all_in'))
    violations.push('ALL IN Label Is Above A Player Head');
  const avatars = Array.from(table.querySelectorAll('.seat__avatar-img')).filter(visible);
  const centre = (element: Element) => {
    const r = box(element);
    // A player is his portrait WITH the plate under it (src/lib/seatOwnership.ts).
    // From the portrait alone this check called ZoeA's 6.8 BB hers while it
    // stood at bluffsh4rk's plate, and no alarm was ever raised (2026-12-25).
    const plate = element.matches('.seat__avatar-img')
      ? element.closest('.seat')?.querySelector(':scope > .seat__info')
      : null;
    if (!plate || !visible(plate)) return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    const p = box(plate);
    return {
      x: (Math.min(r.left, p.left) + Math.max(r.right, p.right)) / 2,
      y: (Math.min(r.top, p.top) + Math.max(r.bottom, p.bottom)) / 2,
    };
  };
  // The chips as well as the ALL IN puck: only the puck used to be asked. A
  // stack still sliding in or out has not come to rest and proves nothing.
  for (const chips of table.querySelectorAll('.seat__bet-chips[data-wager-kind="chips"]')) {
    if (!visible(chips) || !avatars.length) continue;
    if (
      chips
        .getAnimations?.({ subtree: true })
        .some(
          (a) =>
            a.playState === 'running' && Number.isFinite(a.effect?.getComputedTiming().iterations)
        )
    )
      continue;
    const owner = chips.closest('.seat-wrapper');
    if (!owner?.querySelector('.seat__avatar-img')) continue;
    const point = centre(chips);
    const away = (avatar: Element) => {
      const c = centre(avatar);
      return Math.hypot(point.x - c.x, point.y - c.y);
    };
    const nearest = avatars.reduce((a, b) => (away(b) < away(a) ? b : a));
    if (nearest.closest('.seat-wrapper') !== owner)
      violations.push(
        `Bet Reads As Another Player: owner=${owner.querySelector('.seat__name')?.textContent} nearest=${nearest.closest('.seat')?.querySelector('.seat__name')?.textContent}`
      );
  }
  for (const marker of markers) {
    const owner = marker.closest('.seat-wrapper');
    const point = centre(marker);
    const nearest = [...avatars].sort((a, b) => {
      const x = centre(a),
        y = centre(b);
      return Math.hypot(point.x - x.x, point.y - x.y) - Math.hypot(point.x - y.x, point.y - y.y);
    })[0];
    if (!owner || nearest?.closest('.seat-wrapper') !== owner)
      violations.push(
        `ALL IN Marker Reads As Another Player: owner=${owner?.querySelector('.seat__name')?.textContent} nearest=${nearest?.closest('.seat')?.querySelector('.seat__name')?.textContent} marker=${JSON.stringify(point)} bet=${JSON.stringify(centre(marker.parentElement!))}`
      );
    const canvas = table.querySelector('.table-scaler');
    const felt = table.querySelector('.table-surface');
    const art = table.querySelector('.table-art');
    if (!canvas || !felt || !art) {
      violations.push('ALL IN Marker Has No Painted Felt');
      continue;
    }
    const c = box(canvas),
      f = box(felt),
      r = box(marker);
    const inverse = new DOMMatrixReadOnly(getComputedStyle(art).transform).inverse();
    const radius = f.width / 2;
    const x0 = f.left - c.left + radius;
    const upper = f.top - c.top + radius;
    const lower = f.bottom - c.top - radius;
    for (const [x, y] of [
      [r.left, r.top],
      [r.right, r.top],
      [r.right, r.bottom],
      [r.left, r.bottom],
    ]) {
      const raw = new DOMPoint(x - c.left, y - c.top).matrixTransform(inverse);
      const px = raw.x / raw.w,
        py = raw.y / raw.w;
      if (Math.hypot(px - x0, py - Math.min(Math.max(py, upper), lower)) > radius - 0.5)
        violations.push('ALL IN Marker Is Outside Painted Felt');
    }
  }
  /* The character the player actually sees, not its letterbox
   (2026-10-23, post-deploy 39963913337). Bust art is a 125x170
   canvas drawn object-fit: contain into a square box, which the
   per-character gain then scales up; the box's transparent sides
   crossed the board on the acting side seat while the painted
   character stood 12px clear of it. Measure the painted art. */
  const paintedBox = (element: Element): DOMRect => {
    const rect = box(element);
    if (!(element instanceof HTMLImageElement)) return rect;
    const style = getComputedStyle(element);
    const nw = element.naturalWidth;
    const nh = element.naturalHeight;
    if (!nw || !nh || (style.objectFit !== 'contain' && style.objectFit !== 'scale-down'))
      return rect;
    const scale = Math.min(rect.width / nw, rect.height / nh);
    const w = nw * scale;
    const h = nh * scale;
    const [x = '50%', y = '50%'] = style.objectPosition.split(/\s+/);
    const fraction = (value: string) => (value.endsWith('%') ? parseFloat(value) / 100 : 0.5);
    const file = /\/avatars\/table\/((?:free|vip)_[\w-]+(?:@2x)?\.webp)(?:[?#]|$)/.exec(
      element.currentSrc || element.src
    )?.[1];
    const crown = (file && crowns[file]) || 0;
    return new DOMRect(
      rect.left + (rect.width - w) * fraction(x),
      rect.top + (rect.height - h) * fraction(y) + h * crown,
      w,
      h * (1 - crown)
    );
  };
  // Bounds include transparent canvas and the clipped baked-in nameplate.
  // Inspect the actual decoded bytes when those bounds touch the board. Each
  // alpha row is conservatively enclosed, transformed through the real 2D
  // ancestor matrices, and clipped before projection. Unknown pixels or 3D
  // transforms retain the old conservative refusal; they never become a pass.
  const decodedTops = new WeakMap<HTMLImageElement, number>();
  const imagePaintTouches = (
    image: HTMLImageElement,
    target: DOMRect,
    measureTop = false
  ): boolean => {
    try {
      const style = getComputedStyle(image);
      const width = parseFloat(style.width),
        height = parseFloat(style.height);
      const nw = image.naturalWidth,
        nh = image.naturalHeight;
      if (!(width > 0 && height > 0 && nw > 0 && nh > 0) || nw * nh > 4_000_000) return true;
      if (!['contain', 'scale-down', 'cover'].includes(style.objectFit)) return true;
      if (
        [
          'paddingLeft',
          'paddingRight',
          'paddingTop',
          'paddingBottom',
          'borderLeftWidth',
          'borderRightWidth',
          'borderTopWidth',
          'borderBottomWidth',
        ].some((key) => parseFloat(style[key as keyof CSSStyleDeclaration] as string) > 0)
      )
        return true;
      let linear = new DOMMatrix();
      for (let node: Element | null = image; node; node = node.parentElement) {
        const css = getComputedStyle(node);
        if (css.rotate && css.rotate !== 'none' && css.rotate !== '0deg') return true;
        const individualScale = (css.scale || 'none').trim();
        const axes =
          individualScale === 'none'
            ? [1]
            : individualScale
                .split(/\s+/)
                .map((axis) =>
                  axis.endsWith('%') ? Number(axis.slice(0, -1)) / 100 : Number(axis)
                );
        if (
          axes.length > 3 ||
          axes.some((axis) => !Number.isFinite(axis) || axis <= 0) ||
          (axes.length === 3 && axes[2] !== 1)
        )
          return true;
        const sx = axes[0],
          sy = axes[1] ?? sx;
        const matrix = new DOMMatrix(css.transform === 'none' ? undefined : css.transform);
        if (
          [
            matrix.m13,
            matrix.m14,
            matrix.m23,
            matrix.m24,
            matrix.m31,
            matrix.m32,
            matrix.m34,
            matrix.m43,
          ].some((value) => value !== 0) ||
          matrix.m33 !== 1 ||
          matrix.m44 !== 1
        )
          return true;
        // Individual scale composes outside transform. The actual image rectangle
        // below supplies translation, including transform origins and translate.
        linear = new DOMMatrix([sx, 0, 0, sy, 0, 0])
          .multiply(new DOMMatrix([matrix.a, matrix.b, matrix.c, matrix.d, 0, 0]))
          .multiply(linear);
      }
      const corners = [
        [0, 0],
        [width, 0],
        [width, height],
        [0, height],
      ].map(([x, y]) => new DOMPoint(x, y).matrixTransform(linear));
      const rect = box(image);
      if (
        Math.abs(
          Math.max(...corners.map((point) => point.x)) -
            Math.min(...corners.map((point) => point.x)) -
            rect.width
        ) > 0.5 ||
        Math.abs(
          Math.max(...corners.map((point) => point.y)) -
            Math.min(...corners.map((point) => point.y)) -
            rect.height
        ) > 0.5
      )
        return true;
      const dx = rect.left - Math.min(...corners.map((point) => point.x));
      const dy = rect.top - Math.min(...corners.map((point) => point.y));
      const scale =
        style.objectFit === 'cover'
          ? Math.max(width / nw, height / nh)
          : Math.min(width / nw, height / nh, style.objectFit === 'scale-down' ? 1 : Infinity);
      const coordinate = (token: string, space: number) =>
        token.endsWith('%')
          ? (parseFloat(token) * space) / 100
          : token.endsWith('px')
            ? parseFloat(token)
            : token === 'center'
              ? space / 2
              : token === 'left' || token === 'top'
                ? 0
                : token === 'right' || token === 'bottom'
                  ? space
                  : NaN;
      const [px = '50%', py = '50%'] = style.objectPosition.split(/\s+/);
      const ox = coordinate(px, width - nw * scale),
        oy = coordinate(py, height - nh * scale);
      if (![ox, oy, scale].every(Number.isFinite)) return true;
      let left = 0,
        top = 0,
        right = width,
        bottom = height;
      if (style.clipPath && style.clipPath !== 'none') {
        // WebKit retains max(0%, N%) for the shoulder inset. Resolve only
        // that same-unit clamp. Unknown functions still fail closed below.
        const resolvedClip = style.clipPath.replace(
          /max\(0%,\s*(-?\d+(?:\.\d+)?)%\)/g,
          (_, percent: string) => Math.max(0, Number(percent)) + '%'
        );
        const inset = /^inset\(([^)]*)\)$/.exec(resolvedClip);
        if (!inset || inset[1].includes('round')) return true;
        const values = inset[1].trim().split(/\s+/);
        const expanded =
          values.length === 1
            ? [values[0], values[0], values[0], values[0]]
            : values.length === 2
              ? [values[0], values[1], values[0], values[1]]
              : values.length === 3
                ? [values[0], values[1], values[2], values[1]]
                : values;
        if (expanded.length !== 4) return true;
        top = coordinate(expanded[0], height);
        right = width - coordinate(expanded[1], width);
        bottom = height - coordinate(expanded[2], height);
        left = coordinate(expanded[3], width);
        if (![left, top, right, bottom].every(Number.isFinite)) return true;
      }
      const canvas = document.createElement('canvas');
      canvas.width = nw;
      canvas.height = nh;
      const context = canvas.getContext('2d', { willReadFrequently: true });
      if (!context) return true;
      context.drawImage(portraitSource ? portraitSource(image) : image, 0, 0);
      const pixels = context.getImageData(0, 0, nw, nh).data;
      let decodedTop = Infinity;
      for (let row = 0; row < nh; row++) {
        const y0 = Math.max(top, oy + row * scale),
          y1 = Math.min(bottom, oy + (row + 1) * scale);
        if (!(y1 > y0)) continue;
        let lo = nw,
          hi = -1;
        for (let column = 0; column < nw; column++)
          if (pixels[(row * nw + column) * 4 + 3] >= 16) {
            lo = Math.min(lo, column);
            hi = column;
          }
        if (hi < lo) continue;
        const x0 = Math.max(left, ox + lo * scale),
          x1 = Math.min(right, ox + (hi + 1) * scale);
        if (!(x1 > x0)) continue;
        const points = [
          [x0, y0],
          [x1, y0],
          [x1, y1],
          [x0, y1],
        ].map(([x, y]) => new DOMPoint(x, y).matrixTransform(linear));
        if (measureTop) {
          decodedTop = Math.min(decodedTop, Math.min(...points.map((point) => point.y)) + dy);
          continue;
        }
        if (
          Math.max(...points.map((point) => point.x)) + dx > target.left + 0.5 &&
          Math.min(...points.map((point) => point.x)) + dx < target.right - 0.5 &&
          Math.max(...points.map((point) => point.y)) + dy > target.top + 0.5 &&
          Math.min(...points.map((point) => point.y)) + dy < target.bottom - 0.5
        )
          return true;
      }
      if (measureTop && Number.isFinite(decodedTop)) decodedTops.set(image, decodedTop);
      return false;
    } catch {
      return true;
    }
  };
  const paintTouches = (element: Element, target: DOMRect): boolean => {
    if (!intersects(box(element), target)) return false;
    if (element instanceof HTMLImageElement) return imagePaintTouches(element, target);
    if (!element.classList.contains('seat__action')) return true;
    if ((element as HTMLElement).scrollWidth > (element as HTMLElement).clientWidth + 0.5)
      return true;
    for (let node: Element | null = element; node; node = node.parentElement) {
      const css = getComputedStyle(node);
      const matrix = new DOMMatrix(css.transform === 'none' ? undefined : css.transform);
      if (
        !matrix.is2D ||
        matrix.b !== 0 ||
        matrix.c !== 0 ||
        (css.rotate && css.rotate !== 'none' && css.rotate !== '0deg') ||
        (css.scale && css.scale !== 'none' && css.scale !== '1')
      )
        return true;
    }
    const rect = box(element),
      style = getComputedStyle(element);
    const radii = [
      style.borderTopLeftRadius,
      style.borderTopRightRadius,
      style.borderBottomLeftRadius,
      style.borderBottomRightRadius,
    ];
    if (!radii.every((radius) => radius === radii[0]) || !radii[0].endsWith('px')) return true;
    const cssWidth = parseFloat(style.width),
      cssHeight = parseFloat(style.height);
    const scaleX = rect.width / cssWidth,
      scaleY = rect.height / cssHeight;
    if (![scaleX, scaleY].every(Number.isFinite) || Math.abs(scaleX - scaleY) > 0.01) return true;
    const radius = Math.min(parseFloat(radii[0]) * scaleX, rect.width / 2, rect.height / 2);
    if (!(radius > 0)) return true;
    // The same half-pixel tolerance as the original rectangle predicate.
    const x0 = Math.max(rect.left, target.left + 0.5),
      x1 = Math.min(rect.right, target.right - 0.5);
    const y0 = Math.max(rect.top, target.top + 0.5),
      y1 = Math.min(rect.bottom, target.bottom - 0.5);
    if (!(x1 > x0 && y1 > y0)) return false;
    if (
      (x1 > rect.left + radius && x0 < rect.right - radius) ||
      (y1 > rect.top + radius && y0 < rect.bottom - radius)
    )
      return true;
    const cx = x1 <= rect.left + radius ? rect.left + radius : rect.right - radius;
    const cy = y1 <= rect.top + radius ? rect.top + radius : rect.bottom - radius;
    const x = Math.max(x0, Math.min(cx, x1)),
      y = Math.max(y0, Math.min(cy, y1));
    return (x - cx) ** 2 + (y - cy) ** 2 < radius ** 2;
  };
  const board = table.querySelector('.community-area');
  if (board && visible(board)) {
    for (const node of table.querySelectorAll(
      '.seat__info, .seat__avatar-img, .seat__action, .seat__bet-chips'
    ))
      if (visible(node) && paintTouches(node, box(board)))
        violations.push(
          `Player Or Bet Covers Board: ${node.className} ${JSON.stringify({
            seat: node.closest('.seat')?.getAttribute('data-seat-num'),
            name: node.closest('.seat')?.querySelector('.seat__name')?.textContent,
            src: node instanceof HTMLImageElement ? node.currentSrc || node.src : null,
            raw: box(node).toJSON(),
            painted: paintedBox(node).toJSON(),
            board: box(board).toJSON(),
            visibility: getComputedStyle(node).visibility,
            clip: getComputedStyle(node).clipPath,
            viewport: { width: innerWidth, height: innerHeight },
          })}`
        );
  }
  const mini = table.querySelector('.bbj-mini-plate');
  const head = table.querySelector(
    table.getAttribute('data-seats') === '6'
      ? '.seat-wrapper--cap .seat__avatar-img'
      : '.seat-wrapper--top .seat__avatar-img'
  );
  // Equal-height artwork can have transparent canvas above its crown. Keep
  // the existing proximity bounds on actual decoded paint, not that canvas.
  // Unreadable/unsupported pixels retain the conservative original rectangle.
  if (table.getAttribute('data-seats') === '9' && head instanceof HTMLImageElement)
    imagePaintTouches(head, box(head), true);
  const headTop =
    head instanceof HTMLImageElement
      ? (decodedTops.get(head) ?? box(head).top)
      : head && box(head).top;
  const topGap = mini && head && visible(head) ? headTop! - box(mini).bottom : null;
  // A PLO5/PLO6 hand reserves a full card-height lane above the
  // top plate; keep its player close beneath that lane and the BBJ.
  const capPlate = head?.closest('.seat-wrapper')?.querySelector('.seat__info');
  const largeHand = table.querySelector(
    ".seat__cards:is([data-card-count='5'],[data-card-count='6'])"
  );
  const cardWidth = parseFloat(
    table
      .querySelector<HTMLElement>('.table-scaler')
      ?.style.getPropertyValue('--sp-tabled-card-w') || '0'
  );
  const gapLimit =
    largeHand && capPlate && head
      ? Math.max(12, (cardWidth * 92) / 64 + 10 - (box(capPlate).top - headTop!))
      : 12;
  // Outside the rail viewport (landscape, desktop, a tiled table) the top chair
  // keeps its earlier placement: crown to the bar on six-max, close under the
  // Mini BBJ elsewhere. On the portrait phone layout the rail checks above
  // replace both (Dan 2026-11-22: the head may run under the bar).
  if (railViewport) {
    // The rail block above owns the top chair here.
  } else if (
    table.getAttribute('data-seats') === '6' &&
    box(table).width > 480 &&
    head &&
    visible(head)
  ) {
    const scaler = table.querySelector<HTMLElement>('.table-scaler')!;
    const scale = box(scaler).width / scaler.offsetWidth || 1;
    const source = (head as HTMLImageElement).currentSrc || (head as HTMLImageElement).src;
    const file = /\/avatars\/table\/((?:free|vip)_[\w-]+(?:@2x)?\.webp)(?:[?#]|$)/.exec(
      source
    )?.[1];
    const gap = box(head).top + box(head).height * ((file && crowns[file]) || 0) - box(table).top;
    // The phone uses a 600px layout viewport. Its top shown hand reserves a
    // full card-height lane below the jackpot before the player plate, as the
    // real-component portrait matrix already requires. Bound that lane rather
    // than applying the wider desktop's crown crop to a compact showdown.
    const chrome = Array.from(table.querySelectorAll('.bbj-widget, .bbj-mini-plate'))
      .filter(visible)
      .map((node) => box(node).bottom);
    const chromeBottom = chrome.length
      ? Math.max(...chrome)
      : box(table).top +
        (parseFloat(getComputedStyle(table).getPropertyValue('--sp-bbj-plate-h')) || 0);
    const cardHeight = Math.max(
      ((cardWidth * 92) / 64) * scale,
      ...Array.from(
        head.closest('.seat-wrapper')?.querySelectorAll('.seat__cards--revealed .seat__card') || []
      )
        .filter(visible)
        .map((card) => box(card).height)
    );
    const cardLaneGap =
      innerWidth <= 768 && capPlate && cardWidth > 0
        ? chromeBottom - box(table).top + cardHeight + 9 * scale
        : 0;
    const maximumGap = Math.max(2 * scale, cardLaneGap + 2 * scale);
    crownProof = {
      gap,
      maximumGap,
      scale,
      cardWidth,
      chromeBottom,
      plateTop: capPlate ? box(capPlate).top : null,
    };
    if (gap < -12 * scale || gap > maximumGap)
      violations.push('Six-Max Crown Does Not Meet The Top Bar');
  } else if (topGap !== null && (topGap < -1 || topGap > gapLimit))
    violations.push('Top Player Does Not Sit Immediately Below Mini BBJ');
  return {
    violations,
    crownProof,
    restingCollectionEndpoints,
    occupied: plates.length,
    width: innerWidth,
    plateWidths: plates.map((plate) => box(plate).width),
    // Record actual production enlargement, not containment alone.
    avatarPaint: avatars.map((image) => {
      const avatar = image.closest<HTMLElement>('.seat__avatar');
      return {
        seat: image.closest('.seat')?.getAttribute('data-seat-num'),
        source: image instanceof HTMLImageElement ? image.currentSrc || image.src : null,
        scale: Number(avatar?.style.getPropertyValue('--sp-mobile-art-scale') || 1),
        clip: getComputedStyle(image).clipPath,
        bounds: box(image).toJSON(),
      };
    }),
    revealedCards: cards.filter((card) => card.closest('.seat__cards--revealed')).length,
    visibleCards: cards.length,
    allInMarkers: markers.length,
    height: innerHeight,
    topGap,
    boards: table.querySelectorAll('.community-cards__card').length,
  };
}

// The menu disappears before the lazy GameRulesModal chunk has mounted.
// Its dialog, not menu dismissal, is the readiness signal (52755921225).
export async function verifyTableRulesFromMenu(page: Page) {
  await page.getByRole('menuitem', { name: 'Game Rules', exact: true }).click();
  await expect(page.getByRole('menu')).toHaveCount(0);
  const rules = page.getByRole('dialog', { name: / Rules$/ });
  await expect(rules).toBeVisible({ timeout: 15_000 });
  const closeRules = rules.getByRole('button', { name: 'Close Table Rules', exact: true });
  await expect(closeRules).toBeVisible();
  await closeRules.click();
  await expect(rules).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Close Table Rules', exact: true })).toHaveCount(0);
}
