import { readFileSync } from 'node:fs';
// @ts-expect-error untyped CI module
import { simpleBrowserSpecs } from '../../scripts/ci/ui-test-selection.mjs';
// @ts-expect-error untyped CI module
import { cssBeatJobInputs } from '../../scripts/ci/classify-ci-changes.mjs';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import {
  alertsNaming,
  clockMs,
  closedExactly,
  expectedRefundAt,
  nextNightlyClose,
  proofGate,
  refundedBySweep,
  unsettled,
  // @ts-expect-error untyped CI module
} from '../../scripts/ci/certify-private-match-wait.mjs';

const at = (iso: string) => Date.parse(iso);
const MINUTE = 60_000;

describe('the live proof of the private match waiting page', () => {
  it('works out the refund time itself: 160 minutes for a Spin, 3:00 AM Chicago for a Heads-Up', () => {
    const noon = at('2027-01-04T18:00:00Z');
    const nightly = at('2027-01-05T09:00:00Z');
    expect(nextNightlyClose(noon)).toBe(nightly);
    expect(nextNightlyClose(at('2027-01-05T08:59:59Z'))).toBe(nightly);
    expect(nextNightlyClose(nightly)).toBe(nightly + 24 * 60 * MINUTE);
    const spin = (joinedAt: number) =>
      expectedRefundAt({ format: 'spin', joinedAt, timeoutMinutes: 160, now: joinedAt });
    expect(spin(noon)).toBe(noon + 160 * MINUTE);
    expect(spin(at('2027-01-05T07:00:00Z'))).toBe(nightly);
    expect(
      expectedRefundAt({ format: 'heads_up', joinedAt: noon, timeoutMinutes: 160, now: noon })
    ).toBe(nightly);
    // The night the clocks change is an hour shorter, then an hour longer.
    expect(nextNightlyClose(at('2027-03-14T06:30:00Z'))).toBe(at('2027-03-14T08:00:00Z'));
    expect(nextNightlyClose(at('2027-11-07T05:30:00Z'))).toBe(at('2027-11-07T09:00:00Z'));
  });

  it('reads the page clock and nothing else as a clock', () => {
    expect(clockMs('2:39:05')).toBe(((2 * 60 + 39) * 60 + 5) * 1000);
    expect(clockMs(' 39:05 ')).toBe((39 * 60 + 5) * 1000);
    for (const text of ['Due Now', '1 Chip', '', null]) expect(clockMs(text)).toBeNull();
  });

  const escrow = {
    gross_in: 1,
    refund_prize: 0.95,
    refund_fee: 0.05,
    refund_bounty: 0,
    prize_balance: 0,
    fee_balance: 0,
    bounty_balance: 0,
  };
  const settled = {
    before: 8,
    after: 8,
    status: 'CANCELLED',
    match: { status: 'closed', closed_at: 'x' },
    hold: { status: 'cancelled' },
    seats: [{ left_at: 'x' }],
    tables: [{ status: 'closed' }],
    member: { held_chips: 0, locked_chips: 0 },
    escrow,
  };
  it.each([
    ['a cent missing from the wallet', { after: 7.99 }],
    ['a cent too many', { after: 8.01 }],
    ['a match still open', { status: 'REGISTERING' }],
    ['a private match left open', { match: { status: 'open', closed_at: null } }],
    ['a hold left behind', { hold: { status: 'holding' } }],
    ['a seat still held', { seats: [{ left_at: null }] }],
    ['no seat on record', { seats: [] }],
    ['a table still open', { tables: [{ status: 'waiting' }] }],
    ['held chips', { member: { held_chips: 1, locked_chips: 0 } }],
    ['chips left in escrow', { escrow: { ...escrow, prize_balance: 0.95 } }],
    ['a short refund', { escrow: { ...escrow, refund_fee: 0 } }],
    ['no escrow', { escrow: undefined }],
  ])('a closed match with %s fails', (_what, over) => {
    expect(closedExactly(settled)).toEqual([]);
    expect(closedExactly({ ...settled, ...over })).toHaveLength(1);
  });
  it('a swept match is judged by the same rows', () => {
    expect(unsettled(settled)).toEqual([]);
    expect(unsettled({ ...settled, escrow: { ...escrow, gross_in: 2 } })).toHaveLength(1);
  });

  it('finds a refunded match under any number of newer waiting and played ones, old mark or new', async () => {
    const all = Array.from({ length: 260 }, (_, i) => ({
      tournament_id: `t${i}`,
      created_at: `${i}`,
    }));
    const refunded = new Set(['t150', 't255']);
    const rows = async (path: string) => {
      if (path.startsWith('private_seat_first_matches')) {
        expect(path).toContain('status=in.(open,cancelled)');
        const offset = Number(/offset=(\d+)/.exec(path)![1]);
        return all.filter((_, i) => i >= offset && i < offset + 100);
      }
      return /id=in\.\(([^)]*)\)/
        .exec(path)![1]
        .split(',')
        .filter((id) => refunded.has(id))
        .map((id) => ({ id }));
    };
    expect(
      (await refundedBySweep(rows)).map((m: { tournament_id: string }) => m.tournament_id)
    ).toEqual(['t150', 't255']);
    expect(await refundedBySweep(rows, 1)).toHaveLength(1);
  });

  it('finds an alert on any page, and never reads an error as silence', async () => {
    const asked: string[] = [];
    const svc = async (path: string) => {
      asked.push(path);
      if (!path.startsWith('operational_alert_events')) return [];
      return path.endsWith('offset=0')
        ? Array.from({ length: 1000 }, (_, id) => ({ id }))
        : [{ id: 'a', source: 's', payload: { deep: ['match-1'] } }];
    };
    expect(await alertsNaming(svc, ['match-1'], 0, 1)).toEqual([
      { table: 'operational_alert_events', id: 'a', source: 's' },
    ]);
    expect(asked).toHaveLength(4);
    await expect(alertsNaming(async () => ({ message: 'no' }), ['x'], 0, 1)).rejects.toThrow(
      'could not be read'
    );
  });

  it('creates nothing unless the club it opens can be retired and entries are open', () => {
    const open = {
      door: { available: true, private_matches: true },
      health: { maintenance: { phase: 'idle' } },
      frozen: false,
      now: at('2027-01-04T18:00:00Z'),
    };
    expect(proofGate(open).run).toBe(true);
    for (const over of [
      { door: { available: true } },
      { door: { message: 'not found' } },
      { health: null },
      { health: { maintenance: { phase: 'draining' } } },
      { frozen: true },
      { frozen: { message: 'unreadable' } },
      { now: at('2027-01-05T08:10:00Z') }, // 2:10 AM
      { now: at('2027-01-05T10:00:00Z') }, // 4:00 AM
    ])
      expect(proofGate({ ...open, ...over }).run, JSON.stringify(over)).toBe(false);
  });

  it('is started by a person only and uses the certification route', () => {
    const wf = parse(readFileSync('.github/workflows/private-match-wait-proof.yml', 'utf8'));
    expect(Object.keys(wf.on)).toEqual(['workflow_dispatch']);
    expect(wf.concurrency['cancel-in-progress']).toBe(false);
    // The runner signals the step's own process: it must be the script, not a shell around it.
    const run = wf.jobs.prove.steps
      .map((step: { run?: string }) => step.run ?? '')
      .find((line: string) => line.includes('certify-private'));
    expect(run.trim()).toBe('exec node scripts/ci/certify-private-match-wait.mjs');
    const script = readFileSync('scripts/ci/certify-private-match-wait.mjs', 'utf8');
    for (const needed of [
      'createProductionE2EAccount',
      'settleRabbitHuntClub',
      'cleanupOnce(',
      'retireOnSignal(',
    ])
      expect(script).toContain(needed);
    expect(script).not.toContain('fn_ca_mint');
  });

  it('taps as a finger does, and a change to the page or to the tap runs the browser cases', () => {
    const script = readFileSync('scripts/ci/certify-private-match-wait.mjs', 'utf8');
    expect(script).toContain('press: pressAs(device)');
    // Playwright's own tap misses on a page that WebKit draws smaller (finger-tap.mjs).
    expect(script).not.toMatch(/\.tap\(/);
    const spec = 'tests/e2e/css/every-button-of-the-waiting-page-takes-a-tap.spec.ts';
    const job = parse(readFileSync('.github/workflows/ci.yml', 'utf8')).jobs[
      'css-beats-components'
    ];
    const line = job.steps.find((step: { id?: string }) => step.id === 'css-beats').run;
    expect(line).toContain(spec);
    expect(readFileSync('playwright.config.ts', 'utf8')).toMatch(
      /testMatch:\s*\/[^\n]*every-button-of-the-waiting-page-takes-a-tap/
    );
    for (const page of [
      'src/components/table/PrivateMatchWaitScreen.tsx',
      'src/components/table/PrivateMatchWaitScreen.css',
      'src/hooks/useTableEnvironment.ts',
    ])
      expect(simpleBrowserSpecs(process.cwd(), [page], [spec]), page).toEqual([spec]);
    const admits = cssBeatJobInputs(process.cwd());
    for (const tool of ['scripts/ci/finger-tap.mjs', 'scripts/ci/certify-private-match-wait.mjs'])
      expect(admits?.(tool), tool).toBe(true);
  });
});
