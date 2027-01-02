import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// 2026-12-31 01:00Z, alert 466041. A player pressed Buy In at a cash table
// during the maintenance break. The buy-in sheet opened its countdown, and a
// red "Please Try Again In A Few Minutes" was raised on top of it. They came
// back at 01:03:47 and were refused again; entry reopened at 01:05.

const page = readFileSync('src/pages/TablePage.tsx', 'utf8');
const between = (from: string, to: string) => {
  const start = page.indexOf(from);
  expect(start, from).toBeGreaterThan(-1);
  const end = page.indexOf(to, start);
  expect(end, to).toBeGreaterThan(start);
  return page.slice(start, end);
};

describe('a table purchase refused by the maintenance break', () => {
  it('leaves the cash buy-in refusal to the sheet that counts down', () => {
    const refused = between(
      "'TablePage.atomic_table_buyin_returned_failure'",
      "return { status: 'rejected' as const, message };"
    );
    expect(refused).toContain('if (message !== PLATFORM_FROZEN_MESSAGE) toast.error(message);');
    expect(refused.match(/toast\.error\(message\)/g)).toHaveLength(1);
    const sheet = readFileSync('src/components/table/BuyInModal.tsx', 'utf8');
    expect(sheet).toContain('setConfirmError(await withFreezeTime(confirmed.message));');
    expect(sheet).toMatch(
      /confirmed\.message === PLATFORM_FROZEN_MESSAGE\) \{\s*showMaintenanceBreakDialog\(/
    );
  });

  it('never shows the sentence that names no time in a message of its own', () => {
    // Every frozen refusal raised by the page goes through withFreezeTime.
    const raised = [...page.matchAll(/const (frozen\w+) = platformFrozenMessage\(/g)].map(
      (match) => match[1]
    );
    expect(raised.length).toBeGreaterThan(2);
    for (const name of new Set(raised)) {
      expect(page, name).not.toMatch(new RegExp(`toast\\??\\.\\w+(?:\\?\\.)?\\(\\s*${name}\\b`));
    }
    expect(page).toContain('await withFreezeTime(frozenRebuy)');
    expect(page).toContain('await withFreezeTime(frozenMsg)');
  });
});
