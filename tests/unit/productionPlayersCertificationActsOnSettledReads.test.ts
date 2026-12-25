/**
 * The production Players certification acts on a settled page (2026-12-01).
 * Its helper asserts that no directory read was aborted; a step that acts
 * while the page's own first read is under way cancels that read on purpose
 * and fails the run for the app doing the right thing. The helper therefore
 * waits for pending directory reads before it acts.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

it('completeNextPageRead waits for pending directory reads before acting', () => {
  const spec = readFileSync(
    join(__dirname, '..', 'e2e', 'production-club-members.spec.ts'),
    'utf8'
  );
  const start = spec.indexOf('async function completeNextPageRead(');
  expect(start).toBeGreaterThan(-1);
  const body = spec.slice(start, spec.indexOf('await action();', start));
  expect(body).toMatch(/\.poll\(\(\) => probe\.pageRpcPending[\s\S]*?\.toBe\(0\);/);
});

it('marks the actual loaded player record before observing idle reads', () => {
  const spec = readFileSync(
    join(__dirname, '..', 'e2e', 'production-club-members.spec.ts'),
    'utf8'
  );
  const ready = spec.indexOf("await expect(record.locator('#mm-player-name')).toBeVisible");
  const baseline = spec.indexOf('const recordReads = count(record)', ready);
  const mark = spec.indexOf("await record.locator('#mm-player-name').evaluate(mark)", baseline);
  expect(ready).toBeGreaterThan(-1);
  expect(baseline).toBeGreaterThan(ready);
  expect(mark).toBeGreaterThan(baseline);
});

it('requires a new successful directory and summary read after returning to cached Players', () => {
  const spec = readFileSync(
    join(__dirname, '..', 'e2e', 'production-club-members.spec.ts'),
    'utf8'
  );
  const start = spec.indexOf('async function returnToDirectory(');
  expect(start).toBeGreaterThan(-1);
  const body = spec.slice(start, spec.indexOf('async function openMembers(', start));
  const click = body.indexOf('await control.click()');
  expect(click).toBeGreaterThan(0);
  expect(body.slice(0, click)).toContain('await completeNextPageRead(');
  expect(body.slice(0, click)).toMatch(/probe\.summaryRpcPending[\s\S]*?\.toBe\(0\)/);
  expect(body.slice(0, click)).toContain(
    'const summariesBefore = probe.summaryRpcSuccessfulCompletions'
  );
  expect(body.slice(click)).toMatch(
    /probe\.summaryRpcSuccessfulCompletions[\s\S]*?\.toBeGreaterThan\(summariesBefore\)/
  );
  expect(body.slice(click)).toMatch(/probe\.summaryRpcPending[\s\S]*?\.toBe\(0\)/);
  expect(body).not.toContain('waitForTimeout');
});

it('settles the directory before Forward, reopening a record, or restoring its workspace', () => {
  const spec = readFileSync(
    join(__dirname, '..', 'e2e', 'production-club-members.spec.ts'),
    'utf8'
  );
  expect(
    spec.match(/await returnToDirectory\(page, probe, directoryButton\(page\)\)/g)
  ).toHaveLength(4);
  expect(
    spec.match(
      /await returnToDirectory\(page, probe, page\.getByRole\('link', \{ name: \/Back To Players\//g
    )
  ).toHaveLength(2);
  expect(spec).not.toContain('await directoryButton(page).click()');
  const journey = spec.slice(
    spec.indexOf("test('wires the live Player Record"),
    spec.indexOf("test('an idle roster")
  );
  const back = journey.indexOf('await returnToDirectory(page, probe, directoryButton(page))');
  const forward = journey.indexOf('await page.goForward()');
  expect(back).toBeGreaterThan(0);
  expect(forward).toBeGreaterThan(back);
  expect(journey.slice(forward)).toMatch(/probe\.requestAbortCount,[\s\S]*?\.toBe\(0\)/);
});
