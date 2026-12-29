import type { TemporaryCustomizationAccount } from './temporaryCustomizationAccount';
import type { Page, Route } from '@playwright/test';

interface OwnedCustomizationAccount {
  id: string;
  email: string;
}
interface EnrollmentTarget {
  userId: string;
  origin: string;
}

/** Read only: a fresh context receives these markers from the real claim RPC. */
export function customizationEnrollmentObserved(target: EnrollmentTarget) {
  try {
    const session = JSON.parse(localStorage.getItem('smarter-poker-auth') || 'null');
    const browser = localStorage.getItem('ca_device_id');
    const device = localStorage.getItem('ca_enrolled_device_id');
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    return location.origin === target.origin &&
      session?.user?.id === target.userId &&
      browser &&
      device &&
      uuid.test(browser) &&
      uuid.test(device)
      ? { browser, device }
      : null;
  } catch {
    return null;
  }
}

function requireOwnedAccount(account: OwnedCustomizationAccount) {
  if (
    !/^[0-9a-f-]{36}$/i.test(account.id) ||
    !/^ca-customization-cert-[a-z]+(?:-[a-z]+)*-\d+-[0-9a-f-]{36}@example\.invalid$/.test(
      account.email
    )
  )
    throw new Error('Browser pairing requires the owned disposable customization account.');
}

// Two independent contexts must coexist for the realtime and commerce proofs.
// Pair the real second installation before its first claim, since a normal
// unpaired claim now automatically registers a new device and revokes the first.
// Never synthesize a response or write either browser's device markers.
export async function prepareCustomizationPairing(
  page: Page,
  account: TemporaryCustomizationAccount,
  approvingPage?: Page
) {
  if (!approvingPage) return;
  requireOwnedAccount(account);
  const target = { userId: account.id, origin: new URL(approvingPage.url()).origin };
  const existing = await approvingPage.evaluate(customizationEnrollmentObserved, target);
  if (!existing || page.context() === approvingPage.context())
    throw new Error('Pairing requires a separate, enrolled approving browser.');
  const endpoint = '**/rest/v1/rpc/ca_claim_active_login*';
  let pairing: Promise<void> | undefined;
  async function approve(browser: string) {
    const { data } = await account.client.auth.getSession();
    if (data.session?.user.id !== account.id || !browser || browser === existing?.browser)
      throw new Error('Independent customization browser required.');
    const label = 'Customization ' + crypto.randomUUID();
    const request = await account.client.rpc('ca_request_pairing', {
      p_device_id: browser,
      p_target_device_id: existing!.device,
      p_label: label,
    });
    if (request.error || !request.data?.ok || !request.data.request_id)
      throw new Error('The server refused customization pairing.');
    const approval = approvingPage!
      .getByRole('alertdialog')
      .filter({ hasText: 'Add A New Browser?' })
      .filter({ hasText: label });
    // ca_list_devices is intentionally unavailable to signed-in browsers.
    // Require the actual approval receipt before releasing the original claim.
    const [response] = await Promise.all([
      approvingPage!.waitForResponse(
        (response) => {
          const req = response.request();
          if (
            req.method() !== 'POST' ||
            !new URL(response.url()).pathname.endsWith('/rpc/ca_resolve_pairing')
          )
            return false;
          const body = req.postDataJSON();
          return (
            body?.p_request_id === request.data.request_id &&
            body.p_caller_device_id === existing!.browser &&
            body.p_approve === true
          );
        },
        { timeout: 30000 }
      ),
      approval.getByRole('button', { name: 'Approve', exact: true }).click({ timeout: 30000 }),
    ]);
    const decision = response.ok() && (await response.json());
    if (
      decision?.ok !== true ||
      decision.approved !== true ||
      decision.device_id !== existing!.device
    )
      throw new Error('Pairing was not approved for the expected device: ' + response.status());
    await approval.waitFor({ state: 'detached', timeout: 30000 });
  }
  const beforeClaim = async (route: Route) => {
    const req = route.request();
    if (req.method() !== 'POST') return route.fallback();
    const browser = req.postDataJSON()?.p_device_id;
    const sameAccount = await page.evaluate(
      ({ userId, origin, browser }) =>
        location.origin === origin &&
        JSON.parse(localStorage.getItem('smarter-poker-auth') || 'null')?.user?.id === userId &&
        localStorage.getItem('ca_device_id') === browser,
      { ...target, browser }
    );
    if (!sameAccount) throw new Error('Customization claim identity mismatch.');
    pairing ??= approve(browser);
    await pairing;
    await page.unroute(endpoint, beforeClaim);
    await route.fallback();
  };
  await page.route(endpoint, beforeClaim);
}

export async function enrollCustomizationBrowser(
  page: Page,
  account: OwnedCustomizationAccount,
  approvingPage?: Page
) {
  requireOwnedAccount(account);
  const target = { userId: account.id, origin: new URL(page.url()).origin };
  const currentUser = await page.evaluate(() => {
    try {
      return JSON.parse(localStorage.getItem('smarter-poker-auth') || 'null')?.user?.id;
    } catch {
      return null;
    }
  });
  if (currentUser !== account.id) throw new Error('Customization browser identity does not match.');
  if (approvingPage) {
    const existing = await approvingPage.evaluate(customizationEnrollmentObserved, target);
    if (!existing) throw new Error('The approving browser is not enrolled for this account.');
    const enrolled = await page.waitForFunction(customizationEnrollmentObserved, target, {
      timeout: 30_000,
    });
    const joined = await enrolled.jsonValue();
    await enrolled.dispose();
    const retained = await approvingPage.evaluate(customizationEnrollmentObserved, target);
    if (
      !joined ||
      !retained ||
      joined.device !== existing.device ||
      retained.device !== existing.device ||
      joined.browser === existing.browser
    )
      throw new Error('Independent customization browsers did not pair to the same active device.');
  } else {
    const enrolled = await page.waitForFunction(customizationEnrollmentObserved, target, {
      timeout: 30_000,
    });
    await enrolled.dispose();
  }
}
