/**
 * The owner's add-on rule (October 25, 2026) offers the add-on to every seated
 * Horse and leaves "has the chips" and "still has the seat" to the purchase
 * money core. scripts/ci/test-a-horse-without-a-seat-or-chips-is-never-charged-
 * an-add-on.py proves those refusals on the md5-pinned production body in a
 * throwaway PostgreSQL cluster. This keeps that proof wired into CI and bound to
 * the same pre-image the other tournament-row harnesses use.
 */
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { parse } from 'yaml';

const root = resolve(__dirname, '../..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');
const SCRIPT = 'scripts/ci/test-a-horse-without-a-seat-or-chips-is-never-charged-an-add-on.py';

it('runs in the tournament event lane on every change to the proof or its pre-image', () => {
  const workflow = parse(read('.github/workflows/tournament-event-lane.yml'));
  expect(workflow.on.pull_request.paths).toContain(SCRIPT);
  expect(workflow.on.pull_request.paths).toContain(
    'scripts/ci/fixtures/rebuy-off-tournament-row/**'
  );
  const runs = workflow.jobs['tournament-event-lane'].steps.map((s: { run?: string }) => s.run);
  expect(runs).toContain(`python3 ${SCRIPT}`);
});

it('proves the refusals on the md5-pinned production money core', () => {
  const script = read(SCRIPT);
  const md5 = /MD5 = '([0-9a-f]{32})'/.exec(script)?.[1];
  const core = JSON.parse(
    read('scripts/ci/fixtures/rebuy-off-tournament-row/preimages.json')
  ).functions.find(
    (f: { signature: string }) =>
      f.signature ===
      'public.fn_ca_process_tournament_chip_purchase_money_v1(uuid,uuid,text,numeric,numeric,integer,text)'
  );
  expect(md5).toBe(core.md5);
  expect(createHash('md5').update(core.definition).digest('hex')).toBe(md5);
  for (const refusal of [
    'Insufficient club chips: need {PRICE}, have {PRICE - 1}',
    'No Live Seat For This addon - Aborting So No Charge Is Made',
    'Add-on already taken',
  ]) {
    expect(script).toContain(refusal);
  }
  expect(script).toContain("listen_addresses=''");
});
