#!/usr/bin/env node
// EVERY APP UPDATE OPENS EVERY CLUB PAGE (2026-12-31). The whole certificate of a
// standalone club runs after an engine update and once a day; the app is
// published dozens of times a day, and a page breaks when the app or the server
// changes under it. Earn Diamonds had loaded for nobody, in any club, and nothing
// said so until the certificate first opened every page.
//
// It opens the certificate's own kept club (standing-certification-club.mjs),
// signed in as its owner and as one of its players, at phone and at desktop size,
// and only looks: it creates nothing, plays nothing and moves nothing.
//
// Run: SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... VITE_SUPABASE_ANON_KEY=... \
//      node scripts/ci/check-club-pages.mjs
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import {
  APP_ORIGIN,
  CASH_DESCRIPTIONS,
  clients,
  fixtureBrowserId,
} from './certify-rabbit-hunt.mjs';
import { standingClub, standingEmail } from './standing-certification-club.mjs';
import {
  DESKTOP,
  OWNER_PAGES,
  PHONE,
  openOwnerPages,
  pageProblems,
  playerPageProblems,
  signedInPage,
} from './standalone-club-pages.mjs';

/** Who looks, and how: every page each time. */
export const VISITS = Object.freeze([
  { who: 'Owner', size: 'phone', viewport: PHONE, judge: pageProblems },
  { who: 'Owner', size: 'desktop', viewport: DESKTOP, judge: pageProblems },
  { who: 'A', size: 'phone', viewport: PHONE, judge: playerPageProblems },
]);

/**
 * Only what is still wrong the second time: a page opened while its own publish
 * is landing, or through a dropped connection, opens the next time.
 */
export async function visit({ open, pages = OWNER_PAGES, log = () => {} }) {
  const first = await open(pages);
  const again = pages.filter((page) => {
    const name = page.path ?? page.full;
    return first.some((seen) => seen.name === name && seen.problems.length);
  });
  if (!again.length) return [];
  log(`${again.length} pages are opened once more`);
  return (await open(again)).filter((seen) => seen.problems.length);
}

/** The certificate's own limit: a chair kept for longer than this is not its game. */
const LONGEST_GAME_MS = 95 * 60_000;

/**
 * Was this account at a table while its pages were opened? The certificate plays
 * with the same accounts, and the app rightly opens a player's table wherever he
 * is. On 2027-01-01 two pages "left the club" that way (run 53135410626).
 *
 * An answer that cannot be read is no excuse: the fault stands.
 */
export async function playedDuring({ svc, userId, since }) {
  const chairs = await svc(
    `table_seats?user_id=eq.${userId}` +
      `&joined_at=gte.${new Date(since - LONGEST_GAME_MS).toISOString()}` +
      `&or=(left_at.is.null,left_at.gte.${new Date(since).toISOString()})&select=table_id&limit=1`
  ).catch(() => null);
  return Array.isArray(chairs) && chairs.length > 0;
}

async function main() {
  const SUPA = String(process.env.SUPABASE_URL || '').replace(/\/$/, '');
  const c = clients({
    SUPA,
    SR: process.env.SUPABASE_SERVICE_ROLE_KEY,
    ANON: process.env.VITE_SUPABASE_ANON_KEY,
  });
  const conclude = (conclusion, text) => {
    if (process.env.GITHUB_OUTPUT)
      appendFileSync(process.env.GITHUB_OUTPUT, `conclusion=${conclusion}\n`);
    if (process.env.GITHUB_STEP_SUMMARY)
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
    console.log(`CLUB_PAGES ${conclusion.toUpperCase()}: ${text}`);
  };
  // On a break every page says so, and that is right.
  for (let look = 0; (await c.svcRpc('fn_platform_frozen', {})) !== false; look += 1) {
    if (look >= 30) return conclude('unknown', 'the platform stayed on its break');
    await new Promise((resolve) => setTimeout(resolve, 30_000));
  }
  const owner = await c.sessionFor(standingEmail('Owner'));
  const club = await standingClub({
    svc: c.svc,
    ownerId: owner.userId,
    description: CASH_DESCRIPTIONS.standalone,
  });
  if (!club) return conclude('unknown', 'the certificate has not opened its club yet');
  const sessions = { Owner: owner, A: await c.sessionFor(standingEmail('A')) };
  const [table] = await c.svc(
    `tables?club_id=eq.${club.id}&tournament_id=is.null&select=id&order=created_at.desc&limit=1`
  );
  const { chromium } = await import('playwright');
  const browser = await chromium.launch();
  const wrong = [];
  const playing = [];
  try {
    for (const { who, size, viewport, judge } of VISITS) {
      const since = Date.now();
      const found = await visit({
        log: (text) => console.log(`[${who}, ${size}]`, text),
        open: async (pages) => {
          const page = await signedInPage(browser, {
            session: sessions[who],
            origin: APP_ORIGIN,
            browserId: fixtureBrowserId,
            viewport,
          });
          try {
            return await openOwnerPages({
              page,
              origin: APP_ORIGIN,
              clubId: club.id,
              ids: {
                clubId: club.id,
                userId: sessions.A.userId,
                tableId: table?.id,
                gameType: 'nlh',
              },
              pages,
              judge,
              log: (name, seen) =>
                console.log(`[club-page] ${who}, ${size}:`, name, JSON.stringify(seen)),
            });
          } finally {
            await page.context().close();
          }
        },
      });
      const busy =
        found.length > 0 &&
        (await playedDuring({ svc: c.svc, userId: sessions[who].userId, since }));
      for (const { name, problems } of found)
        (busy ? playing : wrong).push(
          `${who === 'Owner' ? 'owner' : 'player'}, ${size}, ${name || '/'}: ${problems.join('; ')}`
        );
    }
  } finally {
    await browser.close();
  }
  for (const line of wrong) console.log(`::error title=Club page::${line.slice(0, 900)}`);
  if (wrong.length) {
    conclude(
      'failure',
      `${wrong.length} club pages have a fault: ${wrong.join(' | ').slice(0, 1500)}`
    );
    process.exitCode = 1;
    return;
  }
  // Neither a pass nor a fault: the next publish opens these pages again.
  if (playing.length)
    return conclude(
      'unknown',
      `the certificate was playing with this account, so ${playing.length} pages could not be judged: ${playing.join(' | ').slice(0, 1500)}`
    );
  conclude(
    'success',
    `all ${OWNER_PAGES.length} club pages opened for the owner and a player, phone and desktop`
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
