/**
 * A failed tap after arming an account-save response waiter in avatarsOffJourney
 * reports the tap failure cleanly without leaking an unhandled rejection from
 * the abandoned `waitForResponse` promise (sibling of #15682, 2027-01-01).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Page } from '@playwright/test';
import { waitForAccountSave } from '../e2e/support/avatarsOffJourney';

const after = (ms: number, message: string) =>
  new Promise<never>((_, reject) => setTimeout(() => reject(new Error(message)), ms));

describe('an avatars-off tap that fails after arming waitForAccountSave', () => {
  const orphans: unknown[] = [];
  const note = (reason: unknown) => void orphans.push(reason);
  beforeEach(() => {
    orphans.length = 0;
    process.on('unhandledRejection', note);
  });
  afterEach(() => void process.off('unhandledRejection', note));

  for (const [name, saveMs, tapMs] of [
    ['before the tap gives up', 5, 25],
    ['after the tap gives up', 25, 5],
  ] as const) {
    it(`leaves no unhandled rejection when the response wait times out ${name}`, async () => {
      const page = {
        waitForResponse: () => after(saveMs, 'the account save timed out'),
      } as unknown as Page;
      const pending = waitForAccountSave(page, 'user_table_setting');
      await expect(after(tapMs, 'the tap timed out')).rejects.toThrow('the tap timed out');
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(orphans).toEqual([]);
      await expect(pending).rejects.toThrow('the account save timed out');
    });
  }
});
