/**
 * A PLAYER WHO CANNOT ENTER IS HEARD (2026-12-24).
 *
 * The Sign Up card opened with Confirm off the screen. The player closed it,
 * opened it again and got in; no error was raised, so nobody knew. The real
 * card is driven here, and the real collector script.
 */
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ report: vi.fn(), balance: vi.fn() }));
vi.mock('../src/utils/errorReporter', () => ({ reportError: mocks.report }));
vi.mock('../src/services/WalletService', () => ({
  WalletService: { readPlayerBalance: mocks.balance },
}));
vi.mock('../src/lib/supabase', () => ({ supabase: { from: vi.fn() } }));

import { signUpDialog, SignUpHost } from '../src/components/tournament/signUpDialog';
import { _resetEntryCardWatchForTests } from '../src/lib/entryCardWatch';
import { CHIP_UNIT_CENTS } from '../server/src/tournament/tournamentUnit';

let see: ((ratio: number) => void) | null = null;
class FakeObserver {
  constructor(callback: IntersectionObserverCallback) {
    see = (ratio) =>
      callback(
        [{ isIntersecting: ratio > 0, intersectionRatio: ratio } as IntersectionObserverEntry],
        this as unknown as IntersectionObserver
      );
  }
  observe() {}
  unobserve() {}
  disconnect() {}
}

const codes = () =>
  mocks.report.mock.calls.map((call) => call[2]?.code).filter((code) => /^ENTRY_/.test(code));
const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

async function open(over: { tournamentId?: string; userId?: string } = {}) {
  act(() => {
    void signUpDialog({
      name: 'Midday Free Buy',
      buyInAmount: 10,
      buyInFee: 1,
      unitCents: CHIP_UNIT_CENTS,
      tournamentId: 'event-1',
      userId: 'player-1',
      clubId: 'club-1',
      isLateRegistration: true,
      ...over,
    });
  });
  await wait(0);
  screen.getByRole('dialog');
}
async function leave(how: 'Cancel Sign Up' | 'Confirm' | 'Escape' = 'Cancel Sign Up') {
  if (how === 'Escape')
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
  else fireEvent.click(screen.getByRole('button', { name: how }));
  await wait(0);
  expect(screen.queryByRole('dialog')).toBeNull();
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IntersectionObserver', FakeObserver);
  mocks.report.mockReset();
  mocks.balance.mockReset().mockResolvedValue({ balance: 500, source: 'rpc' });
  _resetEntryCardWatchForTests();
  render(<SignUpHost />);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the same player closes and reopens the same card', () => {
  it.each(['Cancel Sign Up', 'Escape'] as const)('is reported after %s, once', async (how) => {
    await open();
    await wait(2_000);
    await leave(how);
    await wait(4_000);
    await open();
    expect(codes()).toEqual(['ENTRY_CARD_REOPENED']);
    const context = mocks.report.mock.calls.find((c) => c[2]?.code)![2];
    expect(context).toEqual({
      code: 'ENTRY_CARD_REOPENED',
      secondsAway: 4,
      tournamentId: 'event-1',
      late: true,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
    });
  });

  it('is not reported after 15 seconds, for another event, or after Confirm', async () => {
    await open();
    await wait(2_000);
    await leave();
    await wait(15_500);
    await open();
    await wait(2_000);
    await leave();
    await open({ tournamentId: 'event-2' });
    await wait(2_000);
    await leave('Confirm');
    await open({ tournamentId: 'event-2' });
    expect(codes()).toEqual([]);
  });

  it('is not reported when an empty wallet explains it', async () => {
    mocks.balance.mockResolvedValue({ balance: 0, source: 'rpc' });
    await open();
    await wait(2_000);
    screen.getByText(/Insufficient Balance/);
    await leave();
    await open();
    expect(codes()).toEqual([]);
  });
});

describe('the card is open and Confirm is out of view', () => {
  it('is reported once', async () => {
    await open();
    act(() => see!(0.1));
    await wait(1_000);
    expect(codes()).toEqual([]);
    await wait(1_000);
    act(() => see!(0));
    await wait(10_000);
    expect(codes()).toEqual(['ENTRY_CONFIRM_HIDDEN']);
    expect(mocks.report.mock.calls.find((c) => c[2]?.code)![2].percentVisible).toBe(10);
  });

  it('is not reported when Confirm comes into view, or the card closes, first', async () => {
    await open();
    act(() => see!(0));
    await wait(1_000);
    act(() => see!(1));
    await wait(5_000);
    act(() => see!(0));
    await wait(1_000);
    await leave('Confirm');
    await wait(5_000);
    expect(codes()).toEqual([]);
  });
});

describe('the report reaches the operational alerts', () => {
  const root = resolve(__dirname, '..');
  const dir = mkdtempSync(join(tmpdir(), 'entry-card-'));
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  writeFileSync(
    join(dir, 'engine.env'),
    'SUPABASE_URL=https://db.invalid\nSUPABASE_SERVICE_ROLE_KEY=test-key\n'
  );
  const money = Object.fromEntries(
    [
      'settlement_failure_rate',
      'settlement_window_hands',
      'settlement_stuck',
      'money_undeclared_triggers',
      'financial_alerts_unresolved',
      'financial_alerts_stale_critical',
      'financial_alerts_distinct_conditions',
      'cron_pg_runs',
      'cron_pg_failures',
      'cron_openclaw_stale',
      'cron_openclaw_worst_silence_minutes',
      'cron_jobs_skipping_all_work',
    ].map((name) => [name, 0])
  );
  writeFileSync(
    join(bin, 'curl'),
    `#!/usr/bin/env bash
case "$*" in
  *fn_monitoring_health_snapshot*) printf '%s' '${JSON.stringify([money])}' ;;
  *client_error_events*) printf '%s' "$ENTRY_ROWS" ;;
  *) exit 7 ;;
esac
`
  );
  chmodSync(join(bin, 'curl'), 0o755);
  const collect = (rows: string) =>
    execFileSync('bash', [join(root, 'server/scripts/collect-monitoring-health.sh')], {
      env: {
        PATH: `${bin}:${process.env.PATH}`,
        ENGINE_ENV_FILE: join(dir, 'engine.env'),
        DRY_RUN: '1',
        ENTRY_ROWS: rows,
      },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('counts players, not reports', () => {
    const out = collect(
      JSON.stringify([
        { user_id: 'a', code: 'ENTRY_CARD_REOPENED' },
        { user_id: 'a', code: 'ENTRY_CARD_REOPENED' },
        { user_id: 'b', code: 'ENTRY_CARD_REOPENED' },
        { user_id: 'a', code: 'ENTRY_CONFIRM_HIDDEN' },
      ])
    );
    expect(out).toMatch(/^poker_entry_card_reopened_users_10m 2$/m);
    expect(out).toMatch(/^poker_entry_confirm_hidden_users_10m 1$/m);
    expect(out).toMatch(/^poker_entry_card_collect_ok 1$/m);
  });

  it('a failed read never prints a zero and never takes the money gauges down', () => {
    const out = collect('{"message":"permission denied"}');
    expect(out).toMatch(/^poker_money_undeclared_triggers 0$/m);
    expect(out).toMatch(/^poker_entry_card_collect_ok 0$/m);
    expect(out).not.toMatch(/^poker_entry_(card_reopened|confirm_hidden)_users/m);
  });

  it('one hidden Confirm, or three reopened cards, raises the alert', () => {
    const rules = readFileSync(join(root, 'infra/monitoring/alert-rules.yml'), 'utf8');
    expect(rules).toMatch(
      /alert: PlayersCouldNotEnterTournament\s+expr: \|\s+poker_entry_confirm_hidden_users_10m >= 1\s+or\s+poker_entry_card_reopened_users_10m >= 3\s/
    );
  });
});
