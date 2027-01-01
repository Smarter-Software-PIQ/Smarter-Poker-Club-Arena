/**
 * A ROUTE IS MEASURED WHERE ITS ACCESS GUARD DECIDED IT LANDS (2026-10-15)
 *
 * Every access guard (UnionCreationGuard, UnionNetworkGuard, PlatformStaffGuard,
 * UnionOverseerGuard, FinancialAdminGate) renders the same status while it asks
 * the database: "Checking Your Access". When the answer is no, the guard
 * replaces the route with <Navigate replace>, for example /unions/create to
 * /community for an account that is not on the union_creators allowlist.
 *
 * The mobile fit audit used to read page.url() after a fixed 2.2 s settle. The
 * capability RPC (with its two read-only retries) can answer after that, so the
 * audit recorded /unions/create as the destination, the guard then redirected
 * while the audit was resizing, and the post-deploy run failed with
 * "unions/create navigated while resizing to tablet". The redirect was the
 * product working; the audit had captured the guard's question instead of its
 * answer (Post-Deploy E2E run 38675266338, 2026-10-15).
 *
 * So the audit waits for the question to be answered before it records where
 * the route landed. A guard that never answers still fails the audit, by name.
 */

import type { Frame, Page, Response } from '@playwright/test';

const rosterId = /^(.*\/clubs\/)([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(\/members\/?)$/i;

// LegacyClubToolRedirect first opens the UUID. SlugEnforcer concurrently
// asks for its public name. Learn that exact mapping from the existing read,
// before the workspace takes its strict path and preference baseline.
export function observeRosterDestination(page: Page, route: string) {
  if (!['players', 'player-sessions'].includes(route) && !/^clubs\/[^/]+\/members$/.test(route))
    return;

  // A fast replace can finish before the audit even begins checking.
  let firstRoster: URL | undefined;
  const remember = (frame: Frame) => {
    if (firstRoster || frame !== page.mainFrame()) return;
    const url = new URL(frame.url());
    if (rosterId.test(url.pathname)) firstRoster = url;
  };
  const destinations = new Map<string, string>();
  const observe = async (response: Response) => {
    const url = new URL(response.url());
    if (
      url.pathname !== '/rest/v1/clubs' ||
      !response.ok() ||
      url.searchParams.get('select')?.replaceAll(' ', '') !== 'slug,union_id,is_union'
    )
      return;
    const key = url.searchParams.get('id');
    if (!key?.startsWith('eq.')) return;
    // A cancelled read is never a destination. A later completed read can
    // still provide it, or the original assertion fails on its own budget.
    const body = await response.json().catch(() => null);
    const row = Array.isArray(body) ? (body.length === 1 ? body[0] : null) : body;
    if (row && !row.is_union && typeof row.slug === 'string' && /^[a-z0-9_-]+$/i.test(row.slug))
      destinations.set(key.slice(3).toLowerCase(), row.slug);
  };
  page.on('framenavigated', remember);
  page.on('response', observe);
  return async () => {
    try {
      const started = new URL(page.url());
      if (!firstRoster && rosterId.test(started.pathname)) firstRoster = started;
      if (started.pathname.endsWith('/auth')) return;
      const deadline = Date.now() + 10_000;
      await page.waitForURL(
        (url) => url.origin === started.origin && /\/clubs\/[^/]+\/members\/?$/.test(url.pathname),
        { timeout: 10_000, waitUntil: 'commit' }
      );
      const initial = firstRoster ?? new URL(page.url());
      const match = rosterId.exec(initial.pathname);
      if (!match) return;
      // The navigation can be observed before Playwright has finished
      // decoding the response. Check both against one bounded deadline.
      while (Date.now() < deadline) {
        const current = new URL(page.url());
        const slug = destinations.get(match[2].toLowerCase());
        if (
          current.origin !== initial.origin ||
          (slug &&
            current.pathname !== initial.pathname &&
            current.pathname !== match[1] + slug + match[3])
        )
          throw new Error('Roster preference workspace navigated while settling');
        if (slug && current.pathname === match[1] + slug + match[3]) return;
        await page.waitForTimeout(100);
      }
      throw new Error('The club UUID did not reach its confirmed roster slug');
    } finally {
      page.off('response', observe);
      page.off('framenavigated', remember);
    }
  };
}

export const ACCESS_CHECK_STATUS_TEXT = 'Checking Your Access';

/** The slice of a Playwright Page this needs, so it can be unit tested. */
export interface AccessCheckPage {
  url(): string;
  getByRole(
    role: 'status',
    options: { name?: string | RegExp }
  ): { filter(options: { hasText: string }): { count(): Promise<number> } };
  locator(selector: string): {
    getAttribute(name: string, options?: { timeout: number }): Promise<string | null>;
  };
  waitForTimeout(ms: number): Promise<void>;
}

/**
 * Resolve once no "Checking Your Access" status is on the page. Throws when the
 * check is still pending after `timeoutMs`, which is a guard that cannot decide
 * and is reported as such rather than measured as a page.
 */
export async function awaitAccessDecision(
  page: AccessCheckPage,
  route: string,
  { timeoutMs = 15_000, pollMs = 250 }: { timeoutMs?: number; pollMs?: number } = {}
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const pending = await page
      .getByRole('status', {})
      .filter({ hasText: ACCESS_CHECK_STATUS_TEXT })
      .count();
    if (pending === 0) {
      await captureResponsiveDestination(page, { timeoutMs, pollMs, deadline });
      return;
    }
    if (Date.now() >= deadline) {
      throw new Error(`${route || 'home'} access guard did not decide within ${timeoutMs} ms`);
    }
    await page.waitForTimeout(Math.min(pollMs, Math.max(0, deadline - Date.now())));
  }
}

/** The workspace owns its hydration and complete canonical URL acknowledgement.
 * Its semantic busy state does not depend on directory reads or live sync. */
export async function captureResponsiveDestination(
  page: AccessCheckPage,
  {
    timeoutMs = 10_000,
    pollMs = 100,
    deadline = Date.now() + timeoutMs,
  }: { timeoutMs?: number; pollMs?: number; deadline?: number } = {}
): Promise<string> {
  const began = new URL(page.url());
  if (!/\/clubs\/[^/]+\/members\/?$/.test(began.pathname)) return page.url();
  const remaining = () => {
    const timeout = deadline - Date.now();
    if (timeout <= 0)
      throw new Error(`Roster preference workspace did not settle within ${timeoutMs} ms`);
    return { timeout };
  };
  for (;;) {
    const busy = await page.locator('.members-console').getAttribute('aria-busy', remaining());
    remaining();
    const current = new URL(page.url());
    if (current.origin !== began.origin || current.pathname !== began.pathname) {
      throw new Error('Roster preference workspace navigated while settling');
    }
    if (busy === 'false') return page.url();
    if (Date.now() >= deadline)
      throw new Error(`Roster preference workspace did not settle within ${timeoutMs} ms`);
    await page.waitForTimeout(Math.min(pollMs, remaining().timeout));
  }
}

// A signed-in member's legacy door can pass through a club UUID and a
// canonical slug before it reaches its destination. Neither is a resize.
export function memberDestinationReady(route: string, pathname: string): boolean {
  // SlugEnforcer can finish after the first resize on any club subpage
  // (52623744763, diamond-costs). Never pin the transient UUID as final.
  if (clubIdSegment.test(pathname)) return false;
  if (route === 'invite') return /\/clubs\/[^/]+\/?$/.test(pathname);
  if (route === 'cashier' || /^clubs\/[^/]+\/cashier-classic$/.test(route))
    return /\/clubs\/[^/]+\/cashier\/?$/.test(pathname);
  // ClubJackpotModalRedirect sits behind ClubMemberGuard, so it can run after the
  // address already carries the club's public name (52982714675).
  if (/^clubs\/[^/]+\/jackpot$/.test(route)) return /\/clubs\/[^/]+\/?$/.test(pathname);
  return true;
}

const clubIdSegment = /\/clubs\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?=\/|$)/i;

/**
 * The address a club page keeps. SlugEnforcer replaces /clubs/<id> with
 * /clubs/<slug> once its lookup answers, so page.url() read before that is an
 * address the app is about to leave. A second device opening it lands on the
 * slug, and an exact comparison then fails on a correct page (Post-Deploy E2E
 * run 51453707557, 2026-12-23). A club that never gets its public name is
 * reported as that.
 */
export async function settledClubAddress(
  page: Pick<Page, 'url' | 'waitForTimeout'>,
  { timeoutMs = 20_000, pollMs = 100 }: { timeoutMs?: number; pollMs?: number } = {}
): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (clubIdSegment.test(new URL(page.url()).pathname)) {
    if (Date.now() >= deadline)
      throw new Error(`The club address kept its id for ${timeoutMs} ms: ${page.url()}`);
    await page.waitForTimeout(pollMs);
  }
  return page.url();
}
