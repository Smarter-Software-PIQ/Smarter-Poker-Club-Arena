/**
 * A failed click on a live stack is reported as that click, and the abandoned
 * wait for the save never ends the test behind it (alert 371597, 2027-01-01).
 *
 * The live check asks whether the table stopped dealing before it calls a
 * failure a defect. During the hourly tournament break it never got to ask.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Page } from '@playwright/test';
import { switchByClickingAStack } from '../e2e/support/liveChipDisplaySwitch';

const after = (ms: number, message: string) =>
  new Promise<never>((_, reject) => setTimeout(() => reject(new Error(message)), ms));

/** A table whose stacks cannot be clicked, as under the break screen. */
function coveredTable(saveFailsAfter: number, clickFailsAfter: number): Page {
  const stack = {
    filter: () => stack,
    first: () => stack,
    click: () => after(clickFailsAfter, 'the click timed out'),
  };
  return {
    getByRole: () => ({}),
    locator: () => stack,
    waitForResponse: () => after(saveFailsAfter, 'the save timed out'),
  } as unknown as Page;
}

describe('a click on a live stack that cannot land', () => {
  const orphans: unknown[] = [];
  const note = (reason: unknown) => void orphans.push(reason);
  beforeEach(() => {
    orphans.length = 0;
    process.on('unhandledRejection', note);
  });
  afterEach(() => void process.off('unhandledRejection', note));

  for (const [name, save, click] of [
    ['before the click gives up', 5, 25],
    ['after the click gives up, while the caller reads the engine', 25, 5],
  ] as const) {
    it(`reports the click when the save wait ends ${name}`, async () => {
      await expect(
        switchByClickingAStack(coveredTable(save, click), 'BB', 'tournament table')
      ).rejects.toThrow('the click timed out');
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(orphans).toEqual([]);
    });
  }
});
