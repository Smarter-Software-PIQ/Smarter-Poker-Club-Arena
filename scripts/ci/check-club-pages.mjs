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
// AND IN THE IPHONE'S OWN BROWSER (2027-01-01). Chromium said every page was fine
// and could not have said otherwise of an iPhone, where no page is drawn by
// Chromium. BROWSER picks which visits this run makes; the workflow makes both at
// once, and club-page-times.mjs puts them together and watches the times.
//
// Run: BROWSER=chromium|webkit [VISITS_DIR=dir] SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... VITE_SUPABASE_ANON_KEY=... \
//      node scripts/ci/check-club-pages.mjs
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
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

/** Playwright's name for the iPhone: its size, its density, its touch and its name. */
const IPHONE = 'iPhone 15';

/** Who looks, and how: every page each time. */
export const VISITS = Object.freeze([
  { browser: 'chromium', who: 'Owner', size: 'phone', viewport: PHONE, judge: pageProblems },
  { browser: 'chromium', who: 'Owner', size: 'desktop', viewport: DESKTOP, judge: pageProblems },
  { browser: 'chromium', who: 'A', size: 'phone', viewport: PHONE, judge: playerPageProblems },
  { browser: 'webkit', who: 'Owner', size: 'iPhone', device: IPHONE, judge: pageProblems },
  { browser: 'webkit', who: 'A', size: 'iPhone', device: IPHONE, judge: playerPageProblems },
]);

const person = (who) => (who === 'Owner' ? 'owner' : 'player');

/** When each page that opened properly settled, by who opened it and how. */
export const timesOf = ({ who, size }, seen) =>
  Object.fromEntries(
    seen
      .filter(({ problems, settled }) => !problems.length && Number.isFinite(settled))
      .map(({ name, settled }) => [`${person(who)}, ${size}, ${name || '/'}`, settled])
  );

/**
 * Only what is still wrong the second time: a page opened while its own publish
 * is landing, or through a dropped connection, opens the next time. ready() is
 * waited for first: both looks of run 53182514399 fell into the break of an engine
 * update, and two pages were blamed for the engine's own 503 (2027-01-01).
 */
export async function visit({
  open,
  pages = OWNER_PAGES,
  log = () => {},
  onFirst = () => {},
  ready = async () => {},
}) {
  const first = await open(pages);
  onFirst(first);
  const again = pages.filter((page) => {
    const name = page.path ?? page.full;
    return first.some((seen) => seen.name === name && seen.problems.length);
  });
  if (!again.length) return [];
  await ready();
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
  const { BROWSER = 'chromium', VISITS_DIR = '' } = process.env;
  const visits = VISITS.filter((one) => one.browser === BROWSER);
  if (!visits.length) throw new Error(`no visit is made in ${BROWSER}`);
  if (VISITS_DIR) mkdirSync(VISITS_DIR, { recursive: true });
  const ms = {};
  const SUPA = String(process.env.SUPABASE_URL || '').replace(/\/$/, '');
  const c = clients({
    SUPA,
    SR: process.env.SUPABASE_SERVICE_ROLE_KEY,
    ANON: process.env.VITE_SUPABASE_ANON_KEY,
  });
  const conclude = (conclusion, text) => {
    if (VISITS_DIR)
      writeFileSync(
        join(VISITS_DIR, `visit-${BROWSER}.json`),
        JSON.stringify({ browser: BROWSER, conclusion, text, ms })
      );
    if (process.env.GITHUB_STEP_SUMMARY)
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
    console.log(`CLUB_PAGES ${conclusion.toUpperCase()}: ${text}`);
  };
  // On a break every page says so, and that is right.
  const platformIsOpen = async () => {
    for (let look = 0; (await c.svcRpc('fn_platform_frozen', {})) !== false; look += 1) {
      if (look >= 30) return false;
      await new Promise((resolve) => setTimeout(resolve, 30_000));
    }
    return true;
  };
  if (!(await platformIsOpen())) return conclude('unknown', 'the platform stayed on its break');
  // The other browser's job may ask for the same account at the same moment, and
  // the newer sign-in link replaces the older.
  const sessionFor = (email) =>
    c.sessionFor(email).catch(async () => {
      await new Promise((resolve) => setTimeout(resolve, 3000));
      return c.sessionFor(email);
    });
  const owner = await sessionFor(standingEmail('Owner'));
  const club = await standingClub({
    svc: c.svc,
    ownerId: owner.userId,
    description: CASH_DESCRIPTIONS.standalone,
  });
  if (!club) return conclude('unknown', 'the certificate has not opened its club yet');
  const sessions = { Owner: owner, A: await sessionFor(standingEmail('A')) };
  const [table] = await c.svc(
    `tables?club_id=eq.${club.id}&tournament_id=is.null&select=id&order=created_at.desc&limit=1`
  );
  const playwright = await import('playwright');
  const browser = await playwright[BROWSER].launch();
  const wrong = [];
  const playing = [];
  try {
    for (const { who, size, viewport, device, judge } of visits) {
      const since = Date.now();
      const found = await visit({
        log: (text) => console.log(`[${who}, ${size}]`, text),
        ready: platformIsOpen,
        onFirst: (seen) => Object.assign(ms, timesOf({ who, size }, seen)),
        open: async (pages) => {
          const page = await signedInPage(browser, {
            session: sessions[who],
            origin: APP_ORIGIN,
            browserId: fixtureBrowserId,
            viewport,
            device: device && playwright.devices[device],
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
              timed: true,
              // What it looked like, so a fault of the page can be told from one of the browser.
              onFault: async (name) => {
                if (!VISITS_DIR) return;
                const file = `${who}-${size}-${name || 'club'}`.replace(/[^\w-]+/g, '_');
                await page
                  .screenshot({ path: join(VISITS_DIR, `${file}.png`), timeout: 15_000 })
                  .catch(() => {});
              },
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
          `${person(who)}, ${size}, ${name || '/'}: ${problems.join('; ')}`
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
    `all ${OWNER_PAGES.length} club pages opened in ${BROWSER}: ${visits.map(({ who, size }) => `${person(who)} on ${size}`).join(', ')}`
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
