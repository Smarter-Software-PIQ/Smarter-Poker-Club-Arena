/** AN ACTION CAPTION COVERS NO SEAT (2026-12-31).
 *
 * Production run 52850658130 found a watched six-max table on a 320px phone
 * with one player's FOLD printed over the balance of the player above him and
 * another against the chat button. Four later runs passed, because which seats
 * act, and with how much, is whatever the table happens to be playing.
 *
 * On December 31 the same page drew the upper name boxes a pixel onto the board
 * (run 52920807988), and only on hands whose chairs had stayed on their rail:
 * short six-max pages were still moving chairs to suit the characters seated.
 *
 * Six-max tournaments still moved them, by up to 137px on an ordinary phone, and
 * with the panel closed on a short page put the name boxes on the board.
 *
 * Here the real seats, hook and stylesheets draw every ring at every phone page
 * height, cash and tournament, with every caption the product prints on every
 * seat, and the production proof's own rule reads the result. The chairs may
 * not move for any of it. */
import { expect, test, type Browser, type Page } from '@playwright/test';
import { readLiveMobileTableLayout } from '../support/mobileLiveTableLayout';
import { serveObserverFixture } from '../support/observerAvatarSizingCases';

/** A phone lays its table out 600px wide (useTableEnvironment), so phones of
 * one shape draw one page. Each is drawn once, under the first name. The other
 * rings are drawn on the shortest page, where every chair is closest. */
const PAGES = [
  { phone: '320x568', height: 1065, rings: [2, 6, 9] }, // and 360x640, 375x667
  { phone: '390x664', height: 1021, rings: [6] }, // the browser's bars showing
  { phone: '320x640', height: 1200, rings: [6] },
  { phone: '320x693', height: 1299, rings: [6] }, // and 375x812, 390x844, 430x932
];

const STACK = 1234567.89; // The longest figure a cash seat prints.
/** Tournament chips are whole; only cash prints cents. */
const figure = (amount: number, tournament: boolean) => (tournament ? Math.trunc(amount) : amount);
type Act = [action: string, bet?: number, stack?: number];
/** One act per seat, repeated round the ring. Fold is the narrowest caption
 * and the longest raise the widest, so each stands on every seat at once; the
 * others lie between them. */
const FOLD: Act[] = [['fold']];
const LONGEST: Act[] = [['raise', STACK]];
const HANDS: { name: string; scene: Record<string, string>; captions: Act[][] }[] = [
  {
    name: 'seated PLO6, board dealt',
    scene: { spectator: 'false', cards: '6', villainCards: '6', board: 'dealt' },
    captions: [LONGEST, [['fold'], ['raise', 78.99], ['all_in', 78.99, 0], ['call', 78.99]]],
  },
  {
    name: "seated hold'em before the flop, tournament panel closed",
    scene: { cards: '2', villainCards: '2', board: 'none', tournamentDockCollapsed: 'true' },
    captions: [[['check'], ['call', 12.5], ['bet', 45.5], ['discard']]],
  },
  {
    name: "watched hold'em, board dealt",
    scene: { spectator: 'true', cards: '2', villainCards: '2', board: 'dealt' },
    captions: [FOLD, LONGEST],
  },
];

/** Finish every arrival and wait for the layout's own answer to hold still. */
const settle = (page: Page) =>
  page.evaluate(async () => {
    let previous = '';
    for (let frame = 0, still = 0; still < 3; frame++) {
      if (frame > 300) throw Error('The table never held still');
      for (const animation of document.getAnimations())
        if (Number.isFinite(animation.effect?.getComputedTiming().iterations)) animation.finish();
      await new Promise((done) => requestAnimationFrame(done));
      const now = Array.from(
        document.querySelectorAll('.seat__action,.seat__info,.seat__avatar-img,.seat__card')
      )
        .map((node) => node.getBoundingClientRect())
        .map((r) => [r.left, r.top, r.width].map(Math.round).join())
        .join(' ');
      still = now === previous ? still + 1 : 0;
      previous = now;
    }
  });

const chairs = (page: Page) =>
  page.locator('.seat > .seat__info, .seat__avatar-img').evaluateAll((nodes) =>
    nodes.map((node) => {
      const r = node.getBoundingClientRect();
      return [r.left, r.top, r.width, r.height].map(Math.round);
    })
  );

const show = (page: Page, scene: Record<string, string>, event: string) =>
  page.evaluate(
    ([scene, event]) => {
      Object.assign(document.documentElement.dataset, scene);
      document.dispatchEvent(new Event(event));
    },
    [scene, event] as const
  );

/** How far each chair was carried from its station. */
const carried = (page: Page) =>
  page
    .locator('.seat')
    .evaluateAll((nodes) =>
      nodes.map((node) =>
        ['--sp-opponent-x', '--sp-opponent-y']
          .map((axis) => parseFloat((node as HTMLElement).style.getPropertyValue(axis)) || 0)
          .join()
      )
    );

/** A phone's touch screen, its 600px page, and the scene mounted on it. */
async function openTable(
  browser: Browser,
  phone: string,
  height: number,
  seats: number,
  scene: Record<string, string>
) {
  const [width, screenHeight] = phone.split('x').map(Number);
  const context = await browser.newContext({
    viewport: { width: 600, height },
    screen: { width, height: screenHeight },
    hasTouch: true,
    isMobile: true,
  });
  const page = await context.newPage();
  const { css, fixtureJs } = await serveObserverFixture(page);
  await page.route('http://captions.fixture/', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><html data-seats="${seats}" data-revealed="false" data-dealer="1" data-waitlist="true" data-names="${Array(9).fill('WWWWWWWWWWWWWWWW').join()}" data-wagers="{}"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}</style><body><div id="root"></div>`,
    })
  );
  await page.goto('http://captions.fixture/');
  await show(page, scene, 'before-the-table-mounts');
  await page.addScriptTag({ content: fixtureJs });
  await expect(page.locator('.seat__avatar-img')).toHaveCount(seats);
  await portraits(page);
  await page.evaluate(() => document.fonts.ready);
  return page;
}

const portraits = (page: Page) =>
  page.waitForFunction(() =>
    Array.from(document.querySelectorAll<HTMLImageElement>('.seat__avatar-img')).every(
      (image) => image.complete && image.naturalWidth > 0
    )
  );

for (const { phone, height, rings } of PAGES)
  for (const seats of rings)
    for (const tournament of [false, true])
      test(`every caption clears every plate, card and button, and every plate the board: ${phone} ${seats}-max ${tournament ? 'tournament' : 'cash'}`, async ({
        browser,
        browserName,
      }) => {
        // Placement is arithmetic both engines share. WebKit, several times
        // slower on the runners, answers for the watched table production
        // failed on, at its own text widths.
        const webkit = browserName === 'webkit';
        test.skip(
          webkit && (phone !== '320x568' || seats !== 6 || tournament),
          'WebKit draws the shortest six-max cash page'
        );
        test.setTimeout(webkit ? 120_000 : 60_000);
        const hands = webkit ? HANDS.slice(-1) : HANDS;
        const page = await openTable(browser, phone, height, seats, {
          tournament: String(tournament),
          stack: String(figure(STACK, tournament)),
          jackpot: 'mini',
          avatarMix: 'true',
          ...hands[0].scene,
        });
        await expect(page.locator('.chat-collapsed')).toBeVisible();
        await expect(page.locator('.mtp-lobby-btn')).toBeVisible();

        for (const { name, scene, captions } of hands) {
          await show(page, { ...scene, wagers: '{}' }, 'fixture-next-hand');
          await settle(page);
          const resting = await chairs(page);
          if (seats === 6)
            expect
              .soft(await carried(page), `${name}: every chair stands on its own rail station`)
              .toEqual(Array(6).fill('0,0'));
          for (const acts of captions) {
            const caption = acts.map(([action]) => action).join(', ');
            const table = Array.from({ length: seats }, (_, seat) => acts[seat % acts.length]);
            const wagers = Object.fromEntries(
              table.map(([action, bet = 0, stack = STACK], seat) => [
                seat,
                { action, bet: figure(bet, tournament), stack: figure(stack, tournament) },
              ])
            );
            await show(page, { wagers: JSON.stringify(wagers) }, 'fixture-runout');
            // ALL IN is a puck on the felt; every other act is a caption.
            await expect(page.locator('.seat > .seat__action:visible')).toHaveCount(
              table.filter(([action]) => action !== 'all_in').length
            );
            await settle(page);
            const { violations } = await readLiveMobileTableLayout(page);
            expect
              .soft(
                violations.filter((violation) => /^Action Caption|Covers Board/.test(violation)),
                `${name}: ${caption}`
              )
              .toEqual([]);
            expect.soft(await chairs(page), `${name}: ${caption} moves no chair`).toEqual(resting);
          }
        }
        await page.context().close();
      });

/** Every layout a six-max tournament has, with a ring of plain characters and
 * then of the tallest and widest ones. */
const CHARACTERS = [
  'vip_wolf@2x.webp',
  'vip_aztec_warrior@2x.webp,free_pirate@2x.webp,free_wizard@2x.webp,free_samurai@2x.webp',
];
for (const { phone, height } of [
  { phone: '320x568', height: 1065 }, // and 360x640, 375x667
  { phone: '390x844', height: 1298 }, // and 375x812, 430x932
  { phone: '390x664', height: 1021 }, // the browser's bars showing
  { phone: '375x553', height: 885 },
])
  for (const spectator of [true, false])
    for (const closed of [false, true])
      test(`six-max tournament chairs keep their stations whoever sits in them: ${phone} ${spectator ? 'watched' : 'seated'}, panel ${closed ? 'closed' : 'open'}`, async ({
        browser,
        browserName,
      }) => {
        const webkit = browserName === 'webkit';
        test.skip(
          webkit && (height < 1065 || spectator === closed),
          'WebKit draws the watched table and the closed panel on the two common pages'
        );
        test.setTimeout(webkit ? 120_000 : 60_000);
        const page = await openTable(browser, phone, height, 6, {
          tournament: 'true',
          stack: String(figure(STACK, true)),
          tournamentDockCollapsed: String(closed),
          spectator: String(spectator),
          cards: '6',
          villainCards: '6',
          board: 'dealt',
          jackpot: 'none',
          avatarNames: CHARACTERS[0],
        });
        const stations: number[][][] = [];
        for (const avatarNames of CHARACTERS) {
          await show(page, { avatarNames }, 'fixture-next-hand');
          await portraits(page);
          await settle(page);
          expect.soft(await carried(page), avatarNames).toEqual(Array(6).fill('0,0'));
          stations.push(
            await page
              .locator('.seat > .seat__info')
              .evaluateAll((plates) =>
                plates
                  .map((plate) => plate.getBoundingClientRect())
                  .map((r) => [r.left, r.top, r.width, r.height].map(Math.round))
              )
          );
          const { violations } = await readLiveMobileTableLayout(page);
          expect
            .soft(
              violations.filter((violation) => /Covers Board|Card Outside/.test(violation)),
              avatarNames
            )
            .toEqual([]);
          // On a short felt the lower player's headwear reaches the box above.
          expect
            .soft(
              await page.evaluate(() => {
                const seats = Array.from(document.querySelectorAll<HTMLElement>('.seat-wrapper'));
                const layer = (seat: HTMLElement) => Number(getComputedStyle(seat).zIndex);
                return seats.flatMap((seat, i) => {
                  const plate = seat.querySelector('.seat__info')!.getBoundingClientRect();
                  return seats
                    .filter((other, j) => {
                      const art = other.querySelector('.seat__avatar-img')!.getBoundingClientRect();
                      return (
                        parseFloat(other.style.top) > parseFloat(seat.style.top) &&
                        art.left < plate.right &&
                        art.right > plate.left &&
                        art.top < plate.bottom &&
                        art.bottom > plate.top &&
                        (layer(other) > layer(seat) || (layer(other) === layer(seat) && j > i))
                      );
                    })
                    .map((other) => `${other.style.top} is drawn over ${seat.style.top}`);
                });
              }),
              `${avatarNames}: no portrait covers the name box above it`
            )
            .toEqual([]);
        }
        expect(stations[1], 'the same stations for other characters').toEqual(stations[0]);
        await page.context().close();
      });
