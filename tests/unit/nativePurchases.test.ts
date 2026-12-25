import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockSetLogLevel = vi.fn(async () => undefined);
const mockConfigure = vi.fn(async () => undefined);
const mockLogIn = vi.fn(async () => ({ customerInfo: {} }));
const mockGetCustomerInfo = vi.fn(async () => ({
  customerInfo: { managementURL: 'https://apps.apple.com/account/subscriptions' },
}));
const mockOpenInAppBrowser = vi.fn(async () => undefined);
let currentPlatform: 'ios' | 'android' | 'web' = 'ios';

vi.mock('@revenuecat/purchases-capacitor', () => ({
  Purchases: {
    setLogLevel: (...args: unknown[]) => mockSetLogLevel(...args),
    configure: (...args: unknown[]) => mockConfigure(...args),
    logIn: (...args: unknown[]) => mockLogIn(...args),
    getCustomerInfo: (...args: unknown[]) => mockGetCustomerInfo(...args),
  },
  LOG_LEVEL: { DEBUG: 'DEBUG', WARN: 'WARN' },
  PRODUCT_CATEGORY: { NON_SUBSCRIPTION: 'NON_SUBSCRIPTION', SUBSCRIPTION: 'SUBSCRIPTION' },
}));

vi.mock('../../src/lib/appBase', () => ({
  nativePlatform: () => currentPlatform,
}));

vi.mock('../../src/lib/native/browser', () => ({
  openInAppBrowser: (...args: unknown[]) => mockOpenInAppBrowser(...args),
}));

import {
  __resetPurchasesForTest,
  configurePurchases,
  openNativeSubscriptionManagement,
} from '../../src/lib/native/purchases';

describe('native RevenueCat purchases lifecycle & subscription management guard', () => {
  beforeEach(() => {
    __resetPurchasesForTest();
    currentPlatform = 'ios';
    vi.stubEnv('VITE_REVENUECAT_IOS_KEY', 'appl_public_sdk_test_key_12345');
    mockSetLogLevel.mockClear();
    mockConfigure.mockClear();
    mockLogIn.mockClear();
    mockGetCustomerInfo.mockClear();
    mockOpenInAppBrowser.mockClear();
  });

  it('configures Purchases with userId before calling getCustomerInfo in openNativeSubscriptionManagement', async () => {
    const callOrder: string[] = [];
    mockConfigure.mockImplementationOnce(async () => {
      callOrder.push('configure');
    });
    mockGetCustomerInfo.mockImplementationOnce(async () => {
      callOrder.push('getCustomerInfo');
      return { customerInfo: { managementURL: 'https://apps.apple.com/account/subscriptions' } };
    });

    await openNativeSubscriptionManagement('2d1cd6c3-5700-4af9-a271-d4863fdab20d');

    expect(callOrder).toEqual(['configure', 'getCustomerInfo']);
    expect(mockConfigure).toHaveBeenCalledWith({
      apiKey: 'appl_public_sdk_test_key_12345',
      appUserID: '2d1cd6c3-5700-4af9-a271-d4863fdab20d',
    });
    expect(mockOpenInAppBrowser).toHaveBeenCalledWith(
      'https://apps.apple.com/account/subscriptions'
    );
  });

  it('refuses openNativeSubscriptionManagement cleanly when unconfigured and no userId is passed', async () => {
    await expect(openNativeSubscriptionManagement()).rejects.toThrow('purchases_not_configured');
    expect(mockGetCustomerInfo).not.toHaveBeenCalled();
  });

  it('deduplicates concurrent configurePurchases calls for the same user and calls logIn when switching users', async () => {
    const [a, b] = await Promise.all([
      configurePurchases('10000000-0000-0000-0000-000000000001'),
      configurePurchases('10000000-0000-0000-0000-000000000001'),
    ]);
    expect([a, b]).toEqual([true, true]);
    expect(mockConfigure).toHaveBeenCalledTimes(1);
    expect(mockLogIn).not.toHaveBeenCalled();

    const switched = await configurePurchases('10000000-0000-0000-0000-000000000002');
    expect(switched).toBe(true);
    expect(mockConfigure).toHaveBeenCalledTimes(1);
    expect(mockLogIn).toHaveBeenCalledTimes(1);
    expect(mockLogIn).toHaveBeenCalledWith({
      appUserID: '10000000-0000-0000-0000-000000000002',
    });
  });
});
