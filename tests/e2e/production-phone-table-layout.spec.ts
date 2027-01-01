import { expect, test } from '@playwright/test';
import { requirePlayableTables, TABLE_READINESS_TIMEOUT } from './support/servingTableReadiness';
import { PRODUCTION_LACKS_FIXTURE } from './support/productionFixture';
import { TOO_FEW_SEATED } from './support/cashTableThinned';
import { recordNonVerdict } from './support/nonVerdict';
import { engineDealing, selectDealingTables } from './support/dealingTables';
import { certifyMobileLiveTableLayout } from './support/mobileLiveTableLayout';
import { watchWagers } from './support/wagerOwnership';
import { proveAvatarsOffNotes } from './support/avatarsOffJourney';
import { isSpectatorParticipationMutation } from './support/spectatorParticipation';

/**
 * THE PHONE TABLE, AFTER EVERY PUBLISH (2026-12-26).
 *
 * A phone-sized live table was measured only inside the full Post-Deploy E2E
 * suite, which takes about an hour and is replaced by the next publish: on
 * December 26 most of its runs were cancelled, so most releases were never
 * looked at on a phone, which is where ChrisMorgan21 was misled. This is the
 * phone half of the scoped table proof: minutes long, one per publish, on the
 * same isolated spectator as the desktop half.
 *
 * It opens a live full ring and a live six-max table on a real phone profile,
 * measures the layout, then watches the bets on a tall and a short phone (watchWagers): a bet, ALL IN puck
 * or dealer button that reads as another player's, or hides a figure or a
 * name, and stays so, is red.
 */
/** The approved portrait sizes are a full-height phone's; a browser with its
 *  bars showing is shorter, and that is where a column's chairs close up. */
const SIZES = [
  { width: 393, height: 852, approved: true },
  { width: 390, height: 700, approved: false },
] as const;

test.beforeAll(async () => {
  if (process.env.PHONE_TABLE_LAYOUT_CERTIFICATION === '1') {
    test.setTimeout(TABLE_READINESS_TIMEOUT);
    await requirePlayableTables();
  }
});

test.describe('production phone table layout', () => {
  test.skip(
    process.env.PHONE_TABLE_LAYOUT_CERTIFICATION !== '1',
    'Run only by the desktop-table-layout-proof job in post-deploy-e2e.yml'
  );

  for (const [label, capacities] of [
    ['full ring', [9, 8]],
    ['six-max', [6]],
  ] as const)
    test(`a live ${label} table: every bet reads as its own player's on a phone`, async ({
      page,
      request,
    }, testInfo) => {
      test.setTimeout(300_000);
      const mutations: string[] = [];
      await page.route('**/*', async (route) => {
        const req = route.request();
        if (isSpectatorParticipationMutation(req.method(), req.url())) {
          mutations.push(new URL(req.url()).pathname);
          return route.abort();
        }
        return route.continue();
      });
      const picked = await selectDealingTables(request);
      if (picked.error) throw new Error(`the table catalogue could not be read: ${picked.error}`);
      const tables = capacities.flatMap((capacity) => picked.byCapacity.get(capacity) ?? []);
      const stopped: string[] = [];
      for (const candidate of tables.slice(0, 3)) {
        try {
          let looksWithBets = 0;
          for (const size of SIZES) {
            // Opened at this size, as a phone is: never an open page resized.
            await page.setViewportSize({ width: size.width, height: size.height });
            const response = await page.goto(`table/${candidate.id}`, {
              waitUntil: 'domcontentloaded',
              timeout: 60_000,
            });
            expect(response?.ok(), 'the table document must respond successfully').toBe(true);
            if (/\/auth(?:\/|\?|$)/.test(new URL(page.url()).pathname))
              throw new Error(
                'Production redirected to auth despite the isolated spectator session'
              );
            await expect(page.locator('.table-page:visible .seat__avatar-img').first()).toBeVisible(
              {
                timeout: 30_000,
              }
            );
            if (size.approved)
              await certifyMobileLiveTableLayout(page, testInfo, {
                requireAvatarGrowth: true,
                spectator: true,
                seatChangeToggle: false,
              });
            const bets = await watchWagers(page, { forMs: 20_000 });
            looksWithBets += bets.looksWithBets;
            expect(
              bets.standing,
              `live table ${candidate.id} at ${size.width}x${size.height}: every bet and the dealer button read as their own player's`
            ).toEqual([]);
          }
          console.log(
            'PHONE_LIVE_TABLE_BETS',
            JSON.stringify({ tableId: candidate.id, seats: candidate.capacity, looksWithBets })
          );
          expect(mutations, 'the spectator must never take part in the game').toEqual([]);
          return;
        } catch (error) {
          // Only a table that stopped dealing, or whose players left while it was
          // open, earns another subject.
          const thinned = error instanceof Error && error.message.includes(TOO_FEW_SEATED);
          if (!thinned && (await engineDealing(request, [candidate.id])).has(candidate.id))
            throw error;
          stopped.push(candidate.id);
        }
      }
      await recordNonVerdict(testInfo, {
        title: `phone ${label} live layout`,
        detail: `${PRODUCTION_LACKS_FIXTURE} ${label}/2+seated/running; the pre-merge real-app phone cases still cover it`,
        evidence: { capacities, stopped },
        tag: `phone-${label.replace(/\W/g, '-')}`,
      });
      test.skip(true, `production is dealing no ${label} table right now`);
    });

  test('with avatars off a name opens the player menu, and a note saves and reloads', async ({
    page,
    request,
  }, testInfo) => {
    test.setTimeout(300_000);
    const mutations: string[] = [];
    await page.route('**/*', async (route) => {
      const req = route.request();
      if (isSpectatorParticipationMutation(req.method(), req.url())) {
        mutations.push(new URL(req.url()).pathname);
        return route.abort();
      }
      return route.continue();
    });
    const picked = await selectDealingTables(request);
    if (picked.error) throw new Error(`the table catalogue could not be read: ${picked.error}`);
    const tables = [...picked.byCapacity.values()]
      .flat()
      .sort(
        (a, b) => Number(b.format === 'cash') - Number(a.format === 'cash') || b.seated - a.seated
      );
    const stopped: string[] = [];
    for (const candidate of tables.slice(0, 3)) {
      try {
        await proveAvatarsOffNotes(page, async () => {
          await page.goto(`table/${candidate.id}`, {
            waitUntil: 'domcontentloaded',
            timeout: 60_000,
          });
        });
        expect(mutations, 'the spectator must never take part in the game').toEqual([]);
        return;
      } catch (error) {
        // Only a table that stopped dealing earns another subject.
        if ((await engineDealing(request, [candidate.id])).has(candidate.id)) throw error;
        stopped.push(candidate.id);
      }
    }
    await recordNonVerdict(testInfo, {
      title: 'phone avatars off, signed in',
      detail: `${PRODUCTION_LACKS_FIXTURE} any/2+seated/running; the pre-merge browser cases still tap every name`,
      evidence: { stopped },
      tag: 'phone-avatars-off',
    });
    test.skip(true, 'production is dealing no table right now');
  });
});
