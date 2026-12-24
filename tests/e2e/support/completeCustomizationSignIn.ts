import type { Page } from '@playwright/test';
import type { TemporaryCustomizationAccount } from './temporaryCustomizationAccount';

/**
 * Seed the already-authenticated server-issued Supabase session for a
 * disposable customization account into the shared same-origin SSO key before
 * navigating, matching `DailyMissionsPage.signIn`. Avoids racing World Hub's
 * independently deployed `/auth/login` form while leaving device enrollment
 * (`ca_device_id` / `ca_enrolled_device_id`) completely untouched so real
 * browser enrollment and pairing run unmodified.
 */
export async function seedCustomizationAccountSession(
  page: Page,
  account: TemporaryCustomizationAccount
): Promise<void> {
  const { data: apiSession } = await account.client.auth.getSession();
  if (apiSession.session?.user?.id !== account.id) {
    throw new Error(`Disposable customization account ${account.id} has no matching API session.`);
  }
  await page.context().addInitScript(
    ({ session }) => {
      if (session && !localStorage.getItem('smarter-poker-auth')) {
        localStorage.setItem('smarter-poker-auth', JSON.stringify(session));
      }
    },
    { session: apiSession.session }
  );
}

/**
 * A seeded session that lands on sign-in was lost, and that is the finding.
 * Never recover by typing the account's password: a page records what is typed
 * into it, and the form used to hide the lost session behind a passing run.
 */
export function assertStillSignedIn(page: Page, accountId: string) {
  const { pathname } = new URL(page.url());
  if (pathname.includes('/auth')) {
    throw new Error(`Disposable account ${accountId} was sent to ${pathname} with a live session.`);
  }
}

/** Reach Arena before asking its server-backed Terms gate for a decision. */
export async function completeCustomizationSignIn(page: Page, protectedURL: string) {
  const destination = new URL(protectedURL);
  await page.waitForURL(
    (url) => url.origin === destination.origin && !url.pathname.includes('/auth'),
    {
      timeout: 45_000,
    }
  );
  if (new URL(page.url()).pathname === '/hub/verify-phone') {
    // This is the supported optional welcome action, not phone verification.
    await Promise.all([
      page.waitForURL((url) => url.pathname !== '/hub/verify-phone', { timeout: 30_000 }),
      page.getByRole('button', { name: 'Skip For Now', exact: true }).click(),
    ]);
  }
  if (page.url() !== destination.toString()) {
    await page.goto(destination.toString(), { waitUntil: 'domcontentloaded', timeout: 60_000 });
  }
  await page.waitForURL(destination.toString(), { timeout: 30_000 });
}
