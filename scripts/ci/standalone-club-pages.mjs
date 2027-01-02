// EVERY PAGE OF THE CLUB, OPENED BY ITS OWNER (2026-12-31), the last part of
// scripts/ci/standalone-club-case.mjs.
//
// Each page is opened signed in as the owner, in a real browser, and judged by
// what the owner would meet: it stays on its own address, says something of its
// own, finishes loading, shows no error, and none of its own requests failed. A
// request that failed behind a page that looks fine is a fault all the same.
//
// OWNER_PAGES covers every club address the app has. A new one that is missing
// here fails tests/unit/standaloneClubPages.test.ts.

import { fingerTap } from './finger-tap.mjs';

/** Address after /clubs/:clubId, or a full one, and where it leads when that is another page. */
export const OWNER_PAGES = Object.freeze([
  { path: '' },
  { path: '/agents' },
  { path: '/create-table' },
  { path: '/table-management' },
  { path: '/create-table/:gameType' },
  { path: '/dashboard', leads: '/data' },
  { path: '/operations' },
  { path: '/finance' },
  { path: '/control' },
  { path: '/dashboard-full' },
  { path: '/lobby' },
  { path: '/tournaments' },
  // The Messenger is its own app.
  { path: '/messages', leads: null, elsewhere: true },
  { path: '/settlement' },
  { path: '/data' },
  { path: '/data/advanced', leads: null },
  { path: '/cashier' },
  { path: '/cashier/statements' },
  { path: '/cashier-classic', leads: null },
  { path: '/agent-dashboard' },
  { path: '/applicants' },
  { path: '/members' },
  { path: '/roster-export' },
  { path: '/change-history' },
  { path: '/wheel' },
  { path: '/wheel-operations' },
  { path: '/diamond-games' },
  { path: '/plinko' },
  { path: '/crash' },
  { path: '/crossing' },
  { path: '/mines' },
  { path: '/earn-diamonds' },
  { path: '/diamond-games-operations' },
  { path: '/diamond-costs' },
  { path: '/promo-vault' },
  { path: '/members/:userId' },
  { path: '/members/:userId/statistics' },
  { path: '/jackpot', leads: null },
  { path: '/promotions' },
  { path: '/welcome-message' },
  { path: '/banner-displays' },
  // Why the club cannot be closed yet, said where it is closed. The certificate
  // plays with this club's Horses for half an hour while an app update opens the
  // same pages, and its owner is rightly told so (run 53303831694, 2027-01-02).
  {
    path: '/settings',
    says: [
      'Your Horses Still Have Chips From The Bank. Turn Horses Off, Then Try Again In A Minute.',
    ],
  },
  { path: '/reports' },
  { path: '/hand-review' },
  { path: '/insurance-report' },
  { path: '/tables/:tableId/bomb-settings' },
  { path: '/bomb-pot-report' },
  { path: '/announcements' },
  { path: '/advertise' },
  // Monthly profit is sent to people, never to a reserved test account.
  { path: '/financials', refused: ['403 POST /rest/v1/rpc/fn_club_monthly_pnl'] },
  { path: '/disputes' },
  { path: '/blacklist' },
  { path: '/rules' },
  { path: '/anti-cheat' },
  { path: '/lightning' },
  { full: '/invite/:clubId', leads: null },
]);

/** Club addresses that are not a club owner's, and whose they are. */
export const NOT_THE_OWNERS = Object.freeze({
  'admin/clubs/:clubId/jackpot': 'platform staff',
});

/**
 * Answers that are not a fault on any page, only what the app expects to be told.
 * The HUD is open to a list of people, and the engine answers everybody else who
 * is seated with a plain 404, on purpose, so that nothing is learned from it
 * (server/src/handlers/playerHud.ts). The app then stays quiet. A player whose
 * table was still open was told so on 31 pages in a row (2027-01-02).
 */
export const EXPECTED_ANSWERS = Object.freeze(['404 POST /hud/table']);

const ERROR_TEXT =
  /[^\n]*(?:Could Not Be|Could Not Load|Couldn't|Something Went Wrong|Failed To|Try Again|Access Denied|Not Found|Not Authorized|Do Not Have Access)[^\n]*/gi;

/** What is wrong with a page the owner opened, or nothing. */
export function pageProblems({
  path,
  leads,
  landed,
  headings,
  text,
  loading,
  failed,
  crashes,
  refused = [],
  says = [],
  drawn = false,
}) {
  const problems = [];
  // The player's first run (2027-01-01) read the terms window 56 times and called
  // every page behind it fine.
  if (headings.includes(TERMS)) problems.push('the terms window is in front of it');
  if (leads !== null && landed !== (leads ?? path))
    problems.push(`it led to ${landed || 'the club'}`);
  if (loading) problems.push(`it never finished loading: ${loading}`);
  // A game is drawn rather than written, and its controls are what says so.
  if (!headings.length && !drawn && text.length < 200) problems.push('it is empty');
  for (const line of text.match(ERROR_TEXT) ?? [])
    if (!says.includes(line.trim())) problems.push(`it says: ${line.trim().slice(0, 160)}`);
  for (const request of failed.filter((one) => ![...EXPECTED_ANSWERS, ...refused].includes(one)))
    problems.push(`a request failed: ${request}`);
  for (const crash of crashes) problems.push(`it crashed: ${crash}`);
  return [...new Set(problems)];
}

/** The line that says a page is still waiting, or null. "Opening Welcome Package" is a title, "Checking" alone a label. */
export const stillLoading = (text) =>
  text
    .match(/^\s*(?:Loading\b.*|(?:Checking|Preparing)[ \t]+\S.*|Opening\b.*(?:\.{3}|…))$/im)?.[0]
    .trim() ?? (text.trim().length < 40 ? 'a blank page' : null);

export const PHONE = Object.freeze({ width: 393, height: 852 });
export const DESKTOP = Object.freeze({ width: 1440, height: 900 });

/** What a page says, without its numbers: a clock that runs is not a page still changing. */
const saying = (text) => text.replace(/\d+/g, '');

/**
 * Runs inside the page from its first moment and notes when it settled: the
 * start of the first whole second in which it was waiting for nothing and said
 * the same thing. By the page's own clock, which starts with the navigation, so
 * the checker's looks a second apart are not in the figure.
 */
export const settledWatch = `(() => {
  if (window.top !== window) return;
  const stillLoading = ${stillLoading};
  const saying = ${saying};
  const watch = (window.__clubPageWatch = { settled: null });
  let said = null;
  let since = 0;
  const timer = setInterval(() => {
    const text = document.body ? document.body.innerText : '';
    const now = performance.now();
    if (stillLoading(text) || saying(text) !== said) {
      said = saying(text);
      since = now;
    } else if (now - since >= 1000) {
      watch.settled = Math.round(since);
      clearInterval(timer);
    }
  }, 100);
})()`;

/** When the page settled, in ms, or null for one that never stood still. */
async function settledAt(page) {
  return page
    .waitForFunction(() => window.__clubPageWatch?.settled ?? false, null, { timeout: 3000 })
    .then((found) => found.jsonValue())
    .catch(() => null);
}

/**
 * A browser page in which this account is signed in, as the app keeps a sign-in.
 * device is one of Playwright's, for a phone that is touched and says what it is.
 */
export async function signedInPage(
  browser,
  { session, origin, browserId, viewport = PHONE, device = null }
) {
  const context = await browser.newContext({
    ...(device ?? { viewport }),
    storageState: {
      cookies: [],
      origins: [
        {
          origin,
          localStorage: [
            { name: 'ca_device_id', value: browserId(session.userId) },
            {
              name: 'smarter-poker-auth',
              value: JSON.stringify({
                access_token: session.token,
                refresh_token: session.refresh,
                token_type: 'bearer',
                expires_in: 3600,
                expires_at: Math.floor(Date.now() / 1000) + 3600,
                user: session.user,
              }),
            },
            { name: 'club_arena_welcome_accepted', value: 'true' },
          ],
        },
      ],
    },
  });
  const page = await context.newPage();
  const press = (button) => (device?.hasTouch ? fingerTap(button) : button.click());
  await page.addLocatorHandler(termsWindow(page), () => acceptTerms(page, press));
  // The server shows each account the tour once, the first time it opens the app,
  // over whatever it was about to press. A new reserved account gets it too.
  const tour = page.getByRole('dialog', { name: TOUR, exact: true });
  await page.addLocatorHandler(tour, () =>
    press(tour.getByRole('button', { name: 'Skip Tour', exact: true }))
  );
  return page;
}

const TOUR = 'Poker Arena Tutorial';

const TERMS = 'Terms Of Service';
const termsWindow = (page) => page.getByRole('heading', { name: TERMS, exact: true });

/** New terms are read and agreed to when they are shown, as the person would. */
async function acceptTerms(page, press) {
  await page
    .getByRole('checkbox', {
      name: 'I Have Read And Agree To The Terms Of Service And Privacy Policy',
      exact: true,
    })
    .check();
  await press(page.getByRole('button', { name: 'Accept & Continue', exact: true }));
}

const NOT_ALLOWED = / due to access control checks\.$/;

/**
 * Every error a page threw, without the requests it lost because it was being
 * left. Once another page is on its way, WebKit sends nothing more for the old
 * one: it drops the request at once and calls it "... due to access control
 * checks.", the very words it has for a server that refuses. Club Arena's
 * Messenger page is left for the Messenger, and was called crashed twice in a row
 * for it (run 53249405767, 2027-01-02).
 *
 * The two are told apart by what really happened. A request that was refused was
 * SENT, and fails with the server's reason. One that was dropped is never seen at
 * all, or fails as cancelled. So a page that stays is never excused, nor is a page
 * that leaves when one of its requests was refused first, or on the next page.
 */
export function crashWatch(page) {
  let leaving = false;
  let crashes = [];
  let dropped = [];
  let refused = [];
  page.on('request', (request) => {
    if (request.isNavigationRequest?.() && !request.frame().parentFrame()) leaving = true;
  });
  // Not "navigated": a page that only changes its own address says that too.
  page.on('domcontentloaded', () => (leaving = false));
  page.on('requestfailed', (request) => {
    if (!/cancell?ed/i.test(request.failure()?.errorText ?? '')) refused.push(request.url());
  });
  page.on('pageerror', (error) => {
    const message = String(error?.message ?? error);
    (leaving && NOT_ALLOWED.test(message) ? dropped : crashes).push(message);
  });
  return {
    reset: () => {
      crashes = [];
      dropped = [];
      refused = [];
    },
    add: (message) => crashes.push(message),
    // The address in the message has lost its "https:/".
    all: () =>
      [
        ...crashes,
        ...dropped.filter((message) =>
          refused.some((url) => url.endsWith(message.replace(NOT_ALLOWED, '')))
        ),
      ].map((message) => message.slice(0, 200)),
  };
}

/** How a page says, properly, that it is not this person's. */
const NOT_YOURS =
  /(?:Access Denied|Not Authorized|Do Not Have Access|Staff Only|Owners? Only|Only The Club Owner|Club Staff|Not Available To You)/i;

/**
 * What is wrong with a page a PLAYER opened. He may be told it is not his, or be
 * taken somewhere else in his club; he may never be left waiting, shown nothing,
 * or shown an error, and no page may ask the server for what he cannot have.
 */
export function playerPageProblems(seen) {
  const problems = pageProblems({ ...seen, leads: null });
  return [
    ...(/^https?:/.test(seen.landed) && !seen.elsewhere
      ? [`it left the club for ${seen.landed}`]
      : []),
    ...problems.filter((line) => !(line.startsWith('it says: ') && NOT_YOURS.test(line))),
  ];
}

/**
 * Open every page and return what each one showed. timed also says when it
 * settled; onFault is called while a page with a fault is still on the screen.
 */
export async function openOwnerPages({
  page,
  origin,
  clubId,
  ids,
  pages = OWNER_PAGES,
  judge = pageProblems,
  log = () => {},
  timed = false,
  onFault = async () => {},
}) {
  if (timed) await page.addInitScript({ content: settledWatch });
  const base = `${origin}/hub/club-arena`;
  const seen = [];
  let failed = [];
  const crashes = crashWatch(page);
  page.on('response', (response) => {
    if (response.status() < 400) return;
    const url = new URL(response.url());
    if (url.host.endsWith('supabase.co') || url.host.endsWith('smarter.poker'))
      failed.push(`${response.status()} ${response.request().method()} ${url.pathname}`);
  });
  // Chromium never shows the answer when a picture's address answers with an error
  // in JSON, as Supabase does for a file that is gone: it blocks it and says only
  // that. Three visits passed a page on which WebKit read four 400s (2027-01-01).
  page.on('requestfailed', (request) => {
    if (!/ERR_BLOCKED_BY_ORB/.test(request.failure()?.errorText ?? '')) return;
    const url = new URL(request.url());
    if (url.host.endsWith('supabase.co') || url.host.endsWith('smarter.poker'))
      failed.push(`blocked ${request.method()} ${url.pathname}`);
  });
  // The app puts the club's own short name in the address. Whatever it chose on
  // the first page is this club for all of them; any other club is a fault.
  const names = [clubId];
  const withinClub = (at) => {
    const [, name, rest] = at.match(/\/hub\/club-arena\/clubs\/([^/]+)(.*)$/) ?? [];
    // Another page of the app that names this club, such as its invitation.
    if (!name)
      return at.startsWith(`${base}/`) && at.split('/').some((part) => names.includes(part))
        ? at.slice(base.length)
        : at;
    if (names.length === 1 && name !== clubId) names.push(name);
    return names.includes(name) ? rest.replace(/\/$/, '') : at;
  };
  const fill = (path) => path.replace(/:(\w+)/g, (_, name) => ids[name]);
  for (const entry of pages) {
    // Leave the last page first. What it was still asking for is dropped as it
    // goes, and WebKit says so ("Load failed") only once the next one is opening:
    // a local page that asked for nothing was called crashed (2027-01-01).
    await page.goto('about:blank').catch(() => {});
    failed = [];
    crashes.reset();
    const path = fill(entry.path ?? entry.full);
    const club = `${base}/clubs/${clubId}`;
    let result;
    try {
      const open = () =>
        page.goto(entry.full ? `${base}${path}` : `${club}${path}`, {
          waitUntil: 'domcontentloaded',
          timeout: 60_000,
        });
      // One address of a hundred that never answers is a lost request: a person presses reload, and so does
      // this. It is written down, and a second silence is the page's fault (2027-01-01).
      await open().catch((error) => {
        if (!/Timeout \d+ms exceeded/.test(String(error?.message ?? error))) throw error;
        log(`${path || '/'} did not answer in a minute and was asked again`, {});
        failed = [];
        crashes.reset();
        return open();
      });
      // Settled: nothing says it is loading and the page has stopped changing.
      let last = null;
      let loading = 'nothing was read';
      for (let look = 0; look < 30; look += 1) {
        await page.waitForTimeout(1000);
        const text = await page.locator('body').innerText();
        loading = stillLoading(text);
        // Reading a page does not set off signedInPage's handler: only an action
        // does, and a click that is only tried is one. Agreeing here as well asked
        // twice, and the second one waited for a window the first had closed.
        if (await termsWindow(page).isVisible()) {
          await page.locator('body').click({ trial: true, position: { x: 1, y: 1 } });
          last = null;
          continue;
        }
        if (!loading && saying(text) === last) break;
        last = saying(text);
      }
      const settled = timed ? await settledAt(page) : null;
      const at = page.url().split(/[?#]/)[0];
      result = {
        leads: entry.leads === undefined ? undefined : entry.leads && fill(entry.leads),
        landed: withinClub(at),
        headings: (await page.locator('h1:visible, h2:visible').allInnerTexts())
          .map((h) => h.trim())
          .filter(Boolean),
        text: await page.locator('body').innerText(),
        loading,
        drawn: (await page.locator('button:visible').count()) >= 3,
        refused: entry.refused,
        says: entry.says,
        settled,
      };
    } catch (error) {
      result = { landed: path, headings: [], text: '', loading: null };
      crashes.add(String(error?.message ?? error).split('\n')[0]);
    }
    const problems = judge({
      path,
      ...result,
      elsewhere: entry.elsewhere,
      failed: [...failed],
      crashes: crashes.all(),
    });
    const name = entry.path ?? entry.full;
    log(name || '/', {
      problems,
      landed: result.landed,
      headings: result.headings.slice(0, 3),
      ...(timed ? { settled: result.settled ?? null } : {}),
    });
    if (problems.length) await onFault(name);
    seen.push({ name, problems, headings: result.headings, settled: result.settled ?? null });
  }
  return seen;
}
