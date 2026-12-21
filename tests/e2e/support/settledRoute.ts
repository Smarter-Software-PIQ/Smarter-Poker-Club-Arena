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
      await captureResponsiveDestination(page, { timeoutMs, pollMs, deadline, route });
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
    route,
  }: { timeoutMs?: number; pollMs?: number; deadline?: number; route?: string } = {}
): Promise<string> {
  const began = new URL(page.url());
  const rosterPath = /^(.*\/clubs\/)([^/]+)(\/members\/?$)/;
  const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
  const legacy =
    (route === 'players' || route === 'player-sessions') && began.pathname.endsWith('/' + route);
  const prefix = legacy ? began.pathname.slice(0, -route.length) + 'clubs/' : undefined;
  const requested = route?.match(/^clubs\/([^/]+)\/members$/)?.[1];
  let original = rosterPath.exec(began.pathname);
  if (!legacy && !original) return page.url();
  const remaining = () => {
    const timeout = deadline - Date.now();
    if (timeout <= 0)
      throw new Error(`Roster preference workspace did not settle within ${timeoutMs} ms`);
    return { timeout };
  };
  const refuse = (): never => {
    throw new Error('Roster preference workspace navigated while settling');
  };
  const wait = () => page.waitForTimeout(Math.min(pollMs, remaining().timeout));
  // LegacyClubToolRedirect chooses the club. SlugEnforcer then replaces its
  // UUID, sometimes after the first workspace already reports ready. Both
  // production audit clubs have a canonical slug. Pin it before measuring.
  let canonical: string | undefined;
  for (;;) {
    remaining();
    const current = new URL(page.url());
    if (current.origin !== began.origin) return refuse();
    if (!original && current.pathname === began.pathname) {
      await wait();
      continue;
    }
    const match = rosterPath.exec(current.pathname);
    if (!match || (prefix && match[1] !== prefix)) return refuse();
    original ??= match;
    const id = requested ?? original[2];
    if (match[1] !== original[1] || match[3] !== original[3]) return refuse();
    if (canonical && current.pathname !== canonical) return refuse();
    if (uuid.test(id)) {
      if (match[2] === id) {
        await wait();
        continue;
      }
      if (uuid.test(match[2])) return refuse();
    } else if (match[2] !== id) return refuse();
    canonical = current.pathname;
    const workspace = page.locator('.members-console');
    const busy = await workspace.getAttribute('aria-busy', remaining());
    remaining();
    if (busy === 'false') {
      if (uuid.test(id)) {
        const scope = await workspace.getAttribute('data-roster-scope', remaining());
        remaining();
        // The browser can expose replaceState before React commits that route.
        if (scope === `${id}:${id}`) {
          await wait();
          continue;
        }
        if (scope !== `${match[2]}:${id}`) return refuse();
      }
      if (page.url() === current.href) return current.href;
    }
    await wait();
  }
}

// A signed-in member's legacy door can pass through a club UUID and a
// canonical slug before it reaches its destination. Neither is a resize.
export function memberDestinationReady(route: string, pathname: string): boolean {
  if (route === 'invite') return /\/clubs\/[^/]+\/?$/.test(pathname);
  if (/^clubs\/[^/]+\/cashier-classic$/.test(route))
    return /\/clubs\/[^/]+\/cashier\/?$/.test(pathname);
  return true;
}
