import { readdirSync, readFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';

import ts from 'typescript';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  callServiceRpc,
  withCauses,
  type CustomizationCertificationEnvironment,
} from '../e2e/support/temporaryCustomizationAccount';

const root = resolve(import.meta.dirname, '../..');

function source(path: string) {
  return readFileSync(resolve(root, path), 'utf8');
}

const environment: CustomizationCertificationEnvironment = {
  supabaseUrl: 'https://certification.invalid',
  serviceRoleKey: 'service-role-test-key',
  publishableKey: 'publishable-test-key',
};

describe('customization commerce certification', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('guards overlapping permanent entitlements before charging diamonds', () => {
    const migration = source(
      'supabase/migrations/20260830203000_entitlement_aware_customization_purchases.sql'
    );

    const lock = migration.indexOf('fn_purchase_feature:customization:');
    const ownership = migration.indexOf('sp_theme_asset_is_owned');
    const debit = migration.indexOf('deduct_diamonds');
    expect(lock).toBeGreaterThan(0);
    expect(ownership).toBeGreaterThan(lock);
    expect(debit).toBeGreaterThan(ownership);
    expect(migration).toContain("'ownership_source', 'entitlement'");
    expect(migration).toContain("'ownership_source', 'purchase_receipt'");
  });

  it('keeps the destructive harness reserved and new service keys server-safe', () => {
    const helper = source('tests/e2e/support/temporaryCustomizationAccount.ts');

    expect(helper).toContain("const ACCOUNT_PREFIX = 'ca-customization-cert-'");
    expect(helper).toContain("email.endsWith('@example.invalid')");
    expect(helper).toContain("key.startsWith('sb_secret_')");
    expect(helper).toContain("'cleanup_reserved_certification_account'");
    expect(helper).toContain('{ p_user_id: userId }');
    expect(helper).not.toContain('/auth/v1/admin/users/${encodeURIComponent(account.id)}');
    expect(helper).toContain('reserved fixture still exists after hard delete');
    expect(helper).toContain('withCleanupRetries');
    expect(helper).toContain('PGRST00[0123]');
    expect(helper).toContain('CLEANUP_RETRY_DELAYS_MS');
    expect(helper).toContain("reason !== 'platform_is_frozen'");
    // The freeze is waited OUT on its own end condition, never counted down.
    // `PLATFORM_FREEZE_CLEANUP_ATTEMPTS` was 37 ticks of ten seconds, and none
    // of the 435 breaks measured to 2026-09-30 was ever that short.
    expect(helper).not.toContain('PLATFORM_FREEZE_CLEANUP_ATTEMPTS');
    expect(helper).toContain('awaitPlatformThaw');
    expect(helper).toContain("'fn_platform_frozen'");
    expect(helper).toContain('engine_maintenance_break');
    expect(helper).toContain('PLATFORM_FREEZE_MAX_WAITS');
  });

  it('pairs independent customization browsers before reaching account gates or purchases', () => {
    const realtime = source('tests/e2e/production-customization-realtime.spec.ts');
    const commerce = source('tests/e2e/production-customization-commerce.spec.ts');
    for (const spec of [realtime, commerce]) {
      expect(spec).toContain('await enrollCustomizationBrowser(page, account, approvingPage)');
      expect(spec.indexOf('await prepareCustomizationPairing')).toBeGreaterThan(-1);
      expect(spec.indexOf('await prepareCustomizationPairing')).toBeLessThan(
        spec.indexOf('await page.goto(protectedURL')
      );
      expect(spec.lastIndexOf('await enrollCustomizationBrowser')).toBeGreaterThan(
        spec.indexOf(
          'await page.goto(protectedURL, {',
          spec.indexOf('await signedInUser.dispose()')
        )
      );
      expect(spec.indexOf('await enrollCustomizationBrowser')).toBeLessThan(
        spec.indexOf('await ensureAcceptedTerms')
      );
    }
    expect(realtime).toMatch(
      /signIn\(\s*primaryMobile,\s*baseURL,\s*primaryAccount,\s*'mobile',\s*primaryPage\s*\)/
    );
    expect(commerce).toContain('signInTemporaryAccount(secondDevice, baseURL, buyer, firstPage)');
    const helper = source('tests/e2e/support/customizationBrowserEnrollment.ts');
    expect(helper).toContain("name: 'Approve', exact: true");
    expect(helper).toContain('joined.browser === existing.browser');
    expect(helper).toContain("account.client.rpc('ca_request_pairing'");
    expect(helper).not.toContain("rpc('ca_list_devices'");
    expect(helper).toContain('/rpc/ca_resolve_pairing');
    expect(helper).toContain('body?.p_request_id === request.data.request_id');
    expect(helper).toContain('body.p_caller_device_id === existing!.browser');
    expect(helper).toContain('decision.approved !== true');
    expect(helper).toContain('decision.device_id !== existing!.device');
    expect(helper).toContain('joined.device !== existing.device');
    expect(helper).toContain('retained.device !== existing.device');
    expect(helper).not.toContain('Same As ');
    expect(helper).not.toContain('route.fulfill');
    expect(helper).not.toContain('localStorage.setItem');
    expect(helper).not.toContain('ca_register_new_device');
  });

  it('waits for the projected cash hand before testing the countdown on either browser', () => {
    const spec = source('tests/e2e/gameplay-customization-runtime.spec.ts');
    const start = spec.indexOf('async function expectClassicCountdownOnFelt');
    const check = spec.slice(start, spec.indexOf('\n}', start));
    expect(spec).toContain('hand_number: 7,');
    const hand = check.indexOf("toHaveText('Hand #7'");
    const masthead = check.indexOf('.table-brand__hand');
    expect(masthead).toBeGreaterThan(0);
    expect(hand).toBeGreaterThan(masthead);
    expect(check.indexOf('Hands Before You Can Leave: 2')).toBeGreaterThan(hand);
    expect(spec).toContain('await expectClassicCountdownOnFelt(root)');
    expect(spec).toContain('await expectClassicCountdownOnFelt(writerRoot)');
  });

  it('hydrates TablePage userId synchronously from the local session before the first snapshot', () => {
    const tablePage = source('src/pages/TablePage.tsx');
    expect(tablePage).not.toContain("useState<string>('guest')");
    expect(tablePage).toContain("useState<string>(() => readLocalSession()?.userId || 'guest')");
    expect(tablePage).toContain('supabase.auth.onAuthStateChange');
    expect(tablePage).toContain(
      'if (!authReadFailed && !readLocalSession()?.userId && isMounted.current)'
    );
  });

  it('enrolls the isolated gameplay browsers before opening the table or touching settings', () => {
    const spec = source('tests/e2e/gameplay-customization-runtime.spec.ts');
    const signIn = spec.slice(
      spec.indexOf('async function signIn('),
      spec.indexOf('async function tapReady(')
    );
    const journey = spec.slice(
      spec.indexOf("test.describe('production routed gameplay customization'")
    );
    const enroll = signIn.indexOf(
      'await enrollCustomizationBrowser(page, account, enrollment.approvedBy)'
    );
    expect(enroll).toBeGreaterThan(signIn.indexOf('await completeCustomizationSignIn'));
    expect(enroll).toBeLessThan(signIn.indexOf('await ensureAcceptedTerms'));
    const steps = [
      'await signIn(writer, baseURL, account, {})',
      'await signIn(page, baseURL, account!, { approvedBy: writer })',
      'await page.goto(`clubs/',
      'await settledClubAddress(page)',
      "await expect(page.locator('.club-home')).toBeVisible({ timeout: 30_000 })",
      'assertStillSignedIn(page, account!.id)',
      'await blockProjectedTableWrites(page)',
      'await phone.close()',
      'await signIn(reader, baseURL, account, { approvedBy: writer })',
      'writer.goto(`table/',
    ].map((step) => journey.indexOf(step));
    steps.forEach((step, index) => expect(step).toBeGreaterThan(steps[index - 1] ?? -1));
    expect(journey).not.toMatch(
      /storageState:\s*await|ca_enrolled_device_id|ca_register_new_device/
    );
  });

  it('certifies all live SKUs, double-buy serialization, realtime delivery and RLS', () => {
    const spec = source('tests/e2e/production-customization-commerce.spec.ts');

    expect(spec).toContain('expect(skus.length).toBeGreaterThanOrEqual(60)');
    expect(spec).toContain('for (const sku of purchaseOrder(skus, firstFeature))');
    expect(spec).toContain('Both requests must reach the RPC');
    expect(spec).toContain('await expectNoLockedAssets(secondStudio)');
    expect(spec).toContain("expect(linkedPurchase?.ownership_source).toBe('entitlement')");
    expect(spec).toContain('expect(leakedUnlocks).toEqual([])');
    expect(spec).toContain('cleanupTemporaryCustomizationAccount(environment, account)');
    expect(spec).toContain('await Promise.allSettled(');
  });

  it('keeps the acknowledged preference writer while the other device proves live appearance', () => {
    const spec = source('tests/e2e/production-customization-commerce.spec.ts');
    const appearance = spec.slice(spec.indexOf('await expectNoLockedAssets(secondStudio)'));
    expect(appearance).toContain("await applyAsset(secondStudio, 'Scenes', 'Las Vegas')");
    expect(appearance).not.toContain('await applyAsset(firstStudio,');
    expect(appearance).toContain('await expectAppearance(firstStudio, {');
    expect(appearance).toContain('await expectAppearance(firstStudio, FINAL_APPEARANCE)');
    expect(spec).toContain('pageSaveAccepted(response, ownerId, key, value)');
    expect(spec).toContain('await saved;');
    expect(spec).toContain("'tableStudio.backgroundGroup:global'");
  });

  /**
   * Post-Deploy E2E run 35794208383 printed one line for a teardown failure -
   * `AggregateError: Customization Commerce Certification Cleanup Failed.` -
   * and kept every cause to itself, so the run could only be read as "cleanup
   * failed, reason unknown". 10.86 rule 1: the signal answered without saying
   * what it knew.
   */
  it('folds every teardown cause into the message a reader actually sees', () => {
    const first = new Error('Guarded certification cleanup refused abc: platform_is_frozen');
    const second = new Error('feature_purchases: 61 rows remain');

    const message = withCauses('Cleanup Failed.', [first, second]);
    expect(message).toContain('Cleanup Failed.');
    expect(message).toContain('platform_is_frozen');
    expect(message).toContain('feature_purchases: 61 rows remain');
    expect(message).toContain('[1]');
    expect(message).toContain('[2]');

    expect(withCauses('Nothing went wrong.', [])).toBe('Nothing went wrong.');
    expect(withCauses('Opaque.', ['a plain string'])).toContain('a plain string');
  });

  /*
   * EVERY LIVE CHECK, NOT TWO OF THEM (2027-01-01, alert 371597). The rule named
   * two files, so eight errors in six others still printed only their title. Run
   * 53123178513 said "Published club-news proof or isolated cleanup failed." and
   * its cause could only be guessed.
   */
  it('names the causes of every AggregateError a live check can throw', () => {
    const silent: string[] = [];
    let thrown = 0;
    const entries = readdirSync(resolve(root, 'tests/e2e'), {
      recursive: true,
      withFileTypes: true,
    });
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.ts')) continue;
      const path = relative(root, resolve(entry.parentPath, entry.name));
      const file = ts.createSourceFile(path, source(path), ts.ScriptTarget.Latest, true);
      const visit = (node: ts.Node): void => {
        if (ts.isNewExpression(node) && node.expression.getText() === 'AggregateError') {
          thrown += 1;
          const title = node.arguments?.[1]?.getText() ?? '';
          // One live check joins its errors into the title by hand; that names them too.
          if (!/^withCauses\(|\.map\(/.test(title))
            silent.push(
              `${path}:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1} ${title}`
            );
        }
        ts.forEachChild(node, visit);
      };
      visit(file);
    }
    expect(thrown).toBeGreaterThan(10);
    expect(silent, 'An AggregateError prints only its title: wrap it in withCauses()').toEqual([]);
  });

  it('runs the isolated certification after every successful production publish', () => {
    const workflow = source('.github/workflows/post-deploy-e2e.yml');

    expect(workflow).toContain("CUSTOMIZATION_COMMERCE_CERTIFICATION: '1'");
    expect(workflow).toContain(
      'SUPABASE_SERVICE_ROLE_KEY: ${{ secrets.SUPABASE_SERVICE_ROLE_KEY }}'
    );
    expect(workflow).toContain('tests/e2e/production-customization-commerce.spec.ts');
  });

  it('retries a POST only when PGRST002 proves the RPC was never dispatched', async () => {
    vi.useFakeTimers();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ code: 'PGRST002', message: 'schema cache is reconnecting' }),
          { status: 503 }
        )
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ success: true }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const result = callServiceRpc<{ success: boolean }>(environment, 'safe_probe', {
      reference: 'one-logical-operation',
    });
    await vi.advanceTimersByTimeAsync(500);

    await expect(result).resolves.toEqual({ success: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not retry an ambiguous POST gateway failure that could double-write', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ message: 'gateway unavailable' }), { status: 503 })
      );
    vi.stubGlobal('fetch', fetchMock);

    await expect(callServiceRpc(environment, 'unsafe_probe', { amount: 1 })).rejects.toThrow(
      'failed (503)'
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
