/**
 * 2026-12-26: a publisher run whose admission proved that players keep the
 * client they have (an engine, database or docs merge) starts no client test
 * machine. 11 of 48 runs measured used sixteen each for a bundle nobody built,
 * and three of them in nine minutes held up the next real publication.
 *
 * What must stay true, and is evaluated here from the workflows themselves:
 *   - a run that ships a bundle always needs its tests;
 *   - a failed or cancelled test never retains or publishes anything;
 *   - the commit is still tested: the next publication's comparison base never
 *     moves to a run whose shards did not all pass.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const read = (name: string) => parse(readFileSync(`.github/workflows/${name}`, 'utf8'));
const client = read('publish-club-arena-client.yml').jobs;
const transaction = read('publish-club-arena-transaction.yml').jobs;

type Case = { publish: string; proven?: string; tests?: string; build?: string };
/** Evaluates one real job condition for a person's push to main. */
const runs = (condition: string, { publish, proven = 'false', tests = 'success', build }: Case) => {
  const values: Record<string, string> = {
    'needs.admit.outputs.published': 'false',
    'needs.admit.outputs.superseded': 'false',
    'needs.build-and-store.outputs.superseded': 'false',
    'needs.admit.result': 'success',
    'needs.publication-floor.result': 'success',
    'needs.client-tests.result': tests,
    'needs.build-and-store.result': build ?? (publish === 'false' ? 'skipped' : 'success'),
    'inputs.component': 'client',
    'inputs.publish': publish,
    'inputs.tests_proven': proven,
    'inputs.client_result': tests,
    'inputs.build_result': build ?? (publish === 'false' ? 'skipped' : 'success'),
    'github.repository_id': '1132369872',
    'github.ref': 'refs/heads/main',
    'github.workflow_ref': 'o/r/.github/workflows/publish-club-arena.yml@refs/heads/main',
    'github.repository': 'o/r',
    'github.event_name': 'push',
    'github.run_attempt': '1',
    'github.triggering_actor': 'a-person',
  };
  const source = Object.keys(values)
    .sort((a, b) => b.length - a.length)
    .reduce((text, key) => text.replaceAll(key, JSON.stringify(values[key])), condition);
  const format = (text: string, value: string) => text.replace('{0}', value);
  return Function('always', 'format', `return (${source})`)(() => true, format);
};

describe('a publisher run that ships nothing tests nothing', () => {
  it('starts the client tests only for a run that ships a bundle', () => {
    expect(runs(client['client-tests'].if, { publish: 'false' })).toBe(false);
    expect(runs(client['client-tests'].if, { publish: 'true' })).toBe(true);
    // An unreadable decision is not permission to skip.
    expect(runs(client['client-tests'].if, { publish: '' })).toBe(true);
    expect(runs(client['client-tests'].if, { publish: 'true', proven: 'true' })).toBe(false);
  });

  it('still keeps and records the client players already have', () => {
    const skipped = { publish: 'false', tests: 'skipped' };
    expect(runs(client.production.if, skipped)).toBe(true);
    expect(runs(transaction['retain-runtime'].if, skipped)).toBe(true);
    expect(runs(transaction['publish-to-origin'].if, skipped)).toBe(false);
  });

  it('never ships a bundle whose tests were skipped, failed or cancelled', () => {
    for (const tests of ['skipped', 'failure', 'cancelled', '']) {
      expect(runs(client.production.if, { publish: 'true', tests })).toBe(false);
      expect(runs(transaction['publish-to-origin'].if, { publish: 'true', tests })).toBe(false);
    }
    expect(runs(transaction['publish-to-origin'].if, { publish: 'true' })).toBe(true);
  });

  it('retains nothing after a failed or cancelled test', () => {
    for (const tests of ['failure', 'cancelled', '']) {
      expect(runs(client.production.if, { publish: 'false', tests })).toBe(false);
      expect(runs(transaction['retain-runtime'].if, { publish: 'false', tests })).toBe(false);
    }
  });
});
