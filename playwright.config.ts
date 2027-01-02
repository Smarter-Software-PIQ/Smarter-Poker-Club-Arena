import { defineConfig, devices } from '@playwright/test';
import { cpus } from 'node:os';
import { installStaticOriginDirect } from './tests/e2e/support/staticOriginDirect';
import { installPinnedClientRelease } from './tests/e2e/support/pinnedClientRelease';

const isCI = !!process.env.CI;
/**
 * Club Arena is served under a BASE PATH (/hub/club-arena/), so specs navigate
 * with RELATIVE paths — goto('cashier'), not goto('/cashier'). An absolute path
 * replaces the whole path and escapes the app entirely: goto('/cashier')
 * against https://smarter.poker/hub/club-arena landed on the World Hub's 404
 * page, and every assertion of the form `expect(body).toBeVisible()` passed
 * there, because a 404 page has a body. That is how 92 specs sat green while
 * testing nothing.
 *
 * Relative resolution needs the trailing slash: without it the last path
 * segment is dropped, so BASE_URL=".../hub/club-arena" would send
 * goto('cashier') to /hub/cashier. Normalise it here rather than relying on
 * every caller to remember.
 */
const rawBaseURL = process.env.BASE_URL || 'http://localhost:5173/hub/club-arena/';
const baseURL = rawBaseURL.endsWith('/') ? rawBaseURL : `${rawBaseURL}/`;
const baseHostname = new URL(baseURL).hostname.toLowerCase();
const targetsLocalDevServer =
  baseHostname === 'localhost' || baseHostname === '127.0.0.1' || baseHostname === '[::1]';

/**
 * A production run reads the arena's static files from the arena origin
 * instead of pulling every image, font and chunk through the World Hub's
 * Vercel project on every cold test (tests/e2e/support/staticOriginDirect.ts
 * has the measurements). The document, the service worker script, build-info
 * and every API call still travel the public path. This does nothing for a
 * local or preview target.
 */
installStaticOriginDirect(baseURL);

/**
 * A run the workflow pinned opens the release it started on for its whole
 * length, so a publish that lands meanwhile neither changes nor voids it
 * (tests/e2e/support/pinnedClientRelease.ts). Without a pin this does nothing.
 */
installPinnedClientRelease(baseURL);

export default defineConfig({
  testDir: './tests/e2e',
  // Only pick up Playwright `.spec.ts` files. Vitest test files use `.test.ts`
  // and must never be loaded by Playwright — both runners register a global
  // `Symbol($$jest-matchers-object)` and the second loader throws
  // `TypeError: Cannot redefine property` and halts with "No tests found".
  // See task #169 for the incident that prompted this guard.
  testMatch: /.*\.spec\.ts$/,
  fullyParallel: true,
  forbidOnly: isCI,
  retries: isCI ? 2 : 0,
  /**
   * These specs are read-only smoke checks against a deployed URL — nothing
   * they do can race anything else. Single-worker CI was fine for 34 tests;
   * with the routes/ suite revived it is 149, which at one worker is roughly
   * twenty minutes of everybody's pipeline. Four workers brings it under
   * three, and the run stays well inside what production shrugs off.
   */
  workers: process.env.PLAYWRIGHT_WORKERS
    ? Number(process.env.PLAYWRIGHT_WORKERS)
    : isCI
      ? Math.max(4, Math.floor(cpus().length / 2))
      : undefined,
  reporter: 'html',
  /**
   * Optional authenticated session. tests/e2e/global-setup.ts logs in when
   * SP_EMAIL/SP_PASS are present and writes a storageState; without them it
   * writes an EMPTY state and the suite runs signed out exactly as before.
   * 47 route specs skip themselves on /auth today — this is what lets them
   * actually run, without requiring a credential to exist for the rest to work.
   */
  // The closed ECO proof uses an existing authorized identity and must never
  // run the ordinary fixture's onboarding/membership preparation.
  globalSetup: process.env.E2E_ECO_READONLY === '1' ? undefined : './tests/e2e/global-setup.ts',
  use: {
    baseURL,
    /* Written by globalSetup on every run, so it is never stale and never
       missing. Gitignored — a committed one is a leaked session token. */
    storageState: process.env.E2E_ECO_READONLY === '1' ? undefined : 'tests/e2e/.auth/state.json',
    trace: process.env.E2E_ECO_READONLY === '1' ? 'off' : 'on-first-retry',
    screenshot: process.env.E2E_ECO_READONLY === '1' ? 'off' : 'only-on-failure',
    video: process.env.E2E_ECO_READONLY === '1' ? 'off' : 'on-first-retry',
  },
  projects: [
    {
      name: 'chromium',
      /* This certification deliberately belongs to the real mobile Safari
         transport. Running the same file in Chromium would double the live
         outage and make a green Chromium retry capable of obscuring a WebKit
         regression. */
      // production-desktop-table-layout runs only in its own scoped proof job
      // (playwright.desktop-table-layout.config.ts), never in the sweep.
      testIgnore:
        /production-(?:live-table-realtime|first-run-iphone|desktop-table-layout|phone-table-layout)\.spec\.ts$/,
      use: { ...devices['Desktop Chrome'] },
    },
    {
      name: 'webkit-footer',
      /* The mobile lobby chrome spec runs here too: the three defects it pins
         were photographed on an iPad, and WebKit is the engine that iPad runs. */
      /* The table surface ink guard runs here too (2026-11-28): Safari is
         where most players read the table, and a computed colour or
         transform is the browser's own answer, so WebKit gets asked. */
      /* The note post-it runs here too (2026-12-02): it was reported on an
         iPhone, and stacking, clamp() and aspect-ratio are the engine's own
         answer. The spec sets each viewport itself. */
      /* Coming back from a Player Record runs here too (2026-12-31): WebKit does
         not anchor scrolling for the list, so it must hold its own place. The chips hold still
         here too: the flip was recorded on an iPhone with Reduce Motion on (2026-12-18).
         The private match's waiting page is tapped here too (2027-01-01): the live proof's
         iPhone run could not press Close And Refund. */
      testMatch:
        /(?:footer-(?:visual-regression|route)|roster-return-position|mobile-lobby-chrome|table-surfaces-wear-smarterdesign|the-post-it-is-never-under-the-plate|note-markers-fit-their-rows|a-click-reaches-every-chip-amount|an-action-caption-covers-no-seat|the-chips-hold-still-on-the-felt|every-button-of-the-waiting-page-takes-a-tap|every-button-on-a-lobby-card-takes-a-tap)\.spec\.ts$/,
      use: { ...devices['iPhone 13'] },
    },
    {
      /* A brand-new player on an iPhone, through Complete Your Profile
         (2026-10-17). Real WebKit with an iPhone profile, because the defect
         lived in a WebKit tap landing on TapHaptic's switch. */
      name: 'webkit-first-run',
      testMatch: /production-first-run-iphone\.spec\.ts$/,
      retries: 0,
      use: {
        ...devices['iPhone 13'],
        trace: 'retain-on-failure',
        screenshot: 'only-on-failure',
      },
    },
    {
      name: 'webkit-live-table-realtime',
      testMatch: /production-live-table-(?:realtime|multirun)\.spec\.ts$/,
      /* One failed continuity pass is the verdict. A retry can land on a
         different hand or table and turn a real production freeze green. */
      retries: 0,
      use: {
        ...devices['iPhone 13'],
        trace: 'retain-on-failure',
        screenshot: 'only-on-failure',
        video: 'retain-on-failure',
      },
    },
    {
      /* Desktop Firefox (Gecko) matrix for table proportions, desktop auto-fit,
         and opponent card-back / post-it geometry so Chromium, WebKit, and Gecko
         all run the real CSS/DOM contract (2026-12-13). */
      name: 'firefox-desktop',
      testMatch: /(?:table-proportions|the-post-it-is-never-under-the-plate)\.spec\.ts$/,
      use: { ...devices['Desktop Firefox'] },
    },
  ],
  /* A manual production certification is not necessarily running under CI.
     Starting Vite merely because CI is unset used to put an unrelated local
     process beside a BASE_URL=https://smarter.poker run. Start it only when
     the selected target is actually the local app; retain CI's existing
     externally-managed-server behavior. */
  ...(isCI || !targetsLocalDevServer
    ? {}
    : {
        webServer: {
          command: 'npm run dev',
          url: 'http://localhost:5173',
          reuseExistingServer: true,
          timeout: 120 * 1000,
        },
      }),
});
