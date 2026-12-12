import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import { unionWalletIntentRpc } from '../helpers/unionWalletIntentRpc';

const fx = vi.hoisted(() => ({
  rpc: vi.fn(),
  reportError: vi.fn(),
  unionOwner: '11111111-1111-4111-8111-111111111111',
}));

const durableIntents = unionWalletIntentRpc();

function pageable(value: unknown) {
  const p = Promise.resolve(value) as Promise<unknown> & {
    order: () => unknown;
    range: () => unknown;
  };
  p.order = () => p;
  p.range = () => p;
  return p;
}

const fromChain = (table?: string) => {
  const chain: Record<string, unknown> = {};
  chain.select = () => chain;
  for (const m of ['eq', 'in', 'order', 'limit', 'contains']) {
    chain[m] = () => chain;
  }
  chain.then = (resolvePromise: (v: { data: unknown[]; error: null }) => void) => {
    resolvePromise({
      data:
        table === 'unions'
          ? [{ owner_id: fx.unionOwner }]
          : table === 'union_clubs'
            ? [{ club_id: 'c-1', clubs: { name: 'Club One' } }]
            : [],
      error: null,
    });
  };
  return chain;
};

vi.mock('@/lib/supabase', () => ({
  supabase: {
    rpc: (name: string, args: Record<string, unknown>) =>
      durableIntents.call(name, args, () => fx.rpc(name, args)),
    from: (table: string) => fromChain(table),
  },
}));
vi.mock('@/utils/errorReporter', () => ({ reportError: fx.reportError }));
vi.mock('@/hooks/useAuthUser', () => ({
  useAuthUser: () => ({
    user: { id: '11111111-1111-4111-8111-111111111111' },
    isAuthenticated: true,
    isHydrating: false,
  }),
}));
vi.mock('@/services/UnionApiService', () => ({
  unionApi: {
    promoSend: vi.fn().mockResolvedValue({ success: true }),
    sendToClub: vi.fn().mockResolvedValue({ success: true }),
  },
}));

import UnionWalletModal from '@/components/union/UnionWalletModal';

const ROOT = resolve(__dirname, '../..');
const SCHEMA_WORKFLOW_PATH = resolve(ROOT, '.github/workflows/schema-manifest-refresh.yml');

beforeEach(() => {
  durableIntents.clear();
  localStorage.clear();
  fx.rpc.mockReset();
  fx.reportError.mockReset();
});

afterEach(() => {
  cleanup();
});

describe('UnionWalletModal OwnerWalletClaims single-mount guard', () => {
  it('mounts at most one OwnerWalletClaims across pull-sheet and ledger transitions without duplicate mounts', async () => {
    let claimSubmitted = false;
    fx.rpc.mockImplementation((fn: string) => {
      if (fn === 'fn_union_player_directory') {
        return pageable({
          data: [
            {
              user_id: 'u-2',
              username: 'fish',
              display_name: 'Fish',
              avatar_url: null,
              club_id: 'c-1',
              club_name: 'Club One',
              member_role: 'member',
              member_status: 'active',
            },
          ],
          error: null,
        });
      }
      if (fn === 'fn_owner_wallet_claim_back') {
        claimSubmitted = true;
        return Promise.resolve({
          data: {
            success: true,
            collected_amount: 0,
            outstanding_amount: 50,
            pending_reason: 'promo_restricted',
            promo_restricted_amount: '50.00',
          },
          error: null,
          status: 200,
        });
      }
      if (fn === 'fn_owner_wallet_claims') {
        return Promise.resolve({
          data: claimSubmitted
            ? [
                {
                  op_id: 'op-sheet-1',
                  holder_id: 'u-2',
                  holder_name: 'Fish',
                  source: 'player_wallet',
                  destination: 'union_bank',
                  requested_amount: 50,
                  collected_amount: 0,
                  outstanding_amount: 50,
                  outstanding_amount_text: '50.00',
                  opened_at: '2026-12-12T12:00:00Z',
                  status: 'queued',
                  pending_reason: 'promo_restricted',
                  promo_restricted_amount: '50.00',
                },
              ]
            : [],
          error: null,
        });
      }
      if (fn === 'fn_promo_wallet_ledger') {
        return Promise.resolve({
          data: { authorized: true, total: 0, totals: { in: 0, out: 0, net: 0 }, rows: [] },
          error: null,
        });
      }
      return Promise.resolve({ data: null, error: null });
    });

    render(
      <UnionWalletModal
        isOpen
        onClose={vi.fn()}
        unionId="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
        walletKey="chips"
        walletLabel="Union Bank"
        balance={5000}
      />
    );

    // Before opening Pull Back or Ledger: 0 OwnerWalletClaims instances mounted.
    fireEvent.click(await screen.findByText(/^Fish$/i));
    expect(screen.queryAllByRole('region', { name: 'Owner Wallet Claims' })).toHaveLength(0);
    expect(fx.rpc.mock.calls.filter(([fn]) => fn === 'fn_owner_wallet_claims')).toHaveLength(0);

    // Open the Pull Back sheet: exactly ONE OwnerWalletClaims mounts on the sheet and fetches open claims once.
    fireEvent.click(await screen.findByRole('button', { name: /pull back from Fish/i }));
    await waitFor(() =>
      expect(screen.getAllByRole('region', { name: 'Owner Wallet Claims' })).toHaveLength(1)
    );
    await waitFor(() =>
      expect(fx.rpc.mock.calls.filter(([fn]) => fn === 'fn_owner_wallet_claims')).toHaveLength(1)
    );

    // Submit a queued-only claim: still strictly ONE OwnerWalletClaims mounted and expanded.
    fireEvent.change(screen.getByPlaceholderText('Amount'), { target: { value: '50' } });
    fireEvent.click(screen.getByRole('button', { name: /^pull from Fish$/i }));

    expect(await screen.findByRole('button', { name: 'Release Remaining 50' })).toBeTruthy();
    expect(screen.getAllByRole('region', { name: 'Owner Wallet Claims' })).toHaveLength(1);
    expect(fx.rpc.mock.calls.filter(([fn]) => fn === 'fn_owner_wallet_claims')).toHaveLength(2);

    // Close the sheet: 0 OwnerWalletClaims instances mounted.
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.queryAllByRole('region', { name: 'Owner Wallet Claims' })).toHaveLength(0);

    // Switch to Ledger: strictly ONE OwnerWalletClaims mounts on Ledger.
    fireEvent.click(screen.getByRole('button', { name: 'Ledger' }));
    await waitFor(() =>
      expect(screen.getAllByRole('region', { name: 'Owner Wallet Claims' })).toHaveLength(1)
    );
    await waitFor(() =>
      expect(fx.rpc.mock.calls.filter(([fn]) => fn === 'fn_owner_wallet_claims')).toHaveLength(3)
    );

    // Re-open Pull Back sheet from Ledger: Ledger instance unmounts immediately; still strictly ONE sheet instance.
    fireEvent.click(screen.getByRole('button', { name: /pull back from Fish/i }));
    await waitFor(() =>
      expect(screen.getAllByRole('region', { name: 'Owner Wallet Claims' })).toHaveLength(1)
    );
  });
});

describe('schema-manifest-refresh.yml 7-day early warning threshold', () => {
  it('defines UNANCHORED_BACKLOG_WARNS_AT strictly below UNANCHORED_BACKLOG_FAILS_AT (>= 1) and emits ::warning before the hard error', () => {
    const raw = readFileSync(SCHEMA_WORKFLOW_PATH, 'utf8');
    const parsed = parse(raw) as {
      jobs: Record<
        string,
        {
          steps?: Array<{
            id?: string;
            name?: string;
            env?: Record<string, string | number>;
            run?: string;
          }>;
        }
      >;
    };

    const anchorJob = parsed.jobs['anchor-ledger-days'];
    expect(anchorJob).toBeDefined();
    const anchorStep = anchorJob.steps?.find((s) => s.id === 'anchor');
    expect(anchorStep).toBeDefined();

    const warnsAt = Number(anchorStep?.env?.UNANCHORED_BACKLOG_WARNS_AT);
    const failsAt = Number(anchorStep?.env?.UNANCHORED_BACKLOG_FAILS_AT);
    expect(Number.isInteger(warnsAt)).toBe(true);
    expect(Number.isInteger(failsAt)).toBe(true);
    expect(warnsAt).toBeGreaterThanOrEqual(1);
    expect(warnsAt).toBeLessThan(failsAt);
    expect(warnsAt).toBe(7);
    expect(failsAt).toBe(14);

    const runScript = String(anchorStep?.run ?? '');
    const warnIdx = runScript.indexOf('UNANCHORED_BACKLOG_WARNS_AT');
    const failIdx = runScript.indexOf('if [ "$NEW" -ge "$UNANCHORED_BACKLOG_FAILS_AT" ]');
    expect(warnIdx).toBeGreaterThan(-1);
    expect(failIdx).toBeGreaterThan(warnIdx);
    const warnBlock = runScript.slice(warnIdx, failIdx);
    expect(warnBlock).toContain('::warning title=Ledger anchor::');
    expect(warnBlock).toContain('GITHUB_STEP_SUMMARY');

    // Execute the exact threshold shell block across boundary lag values (6, 7, 13, 14).
    const thresholdBlockStart = runScript.indexOf(
      'if [ "$NEW" -ge "$UNANCHORED_BACKLOG_WARNS_AT" ]'
    );
    expect(thresholdBlockStart).toBeGreaterThan(-1);
    const thresholdScript = runScript.slice(thresholdBlockStart);

    const tmpParent = process.env.TMPDIR || process.env.RUNNER_TEMP || resolve(ROOT, '.tmp');
    mkdirSync(tmpParent, { recursive: true });
    const dir = mkdtempSync(resolve(tmpParent, 'ledger-warn-'));
    try {
      const runForLag = (days: number) => {
        const summaryPath = resolve(dir, `summary-${days}.md`);
        const proc = spawnSync('bash', ['-euo', 'pipefail', '-c', thresholdScript], {
          env: {
            ...process.env,
            NEW: String(days),
            UNANCHORED_BACKLOG_WARNS_AT: String(warnsAt),
            UNANCHORED_BACKLOG_FAILS_AT: String(failsAt),
            GITHUB_STEP_SUMMARY: summaryPath,
          },
          encoding: 'utf8',
        });
        let summary = '';
        try {
          summary = readFileSync(summaryPath, 'utf8');
        } catch {
          summary = '';
        }
        return { proc, summary };
      };

      const at6 = runForLag(6);
      expect(at6.proc.status).toBe(0);
      expect(at6.proc.stdout).not.toContain('::warning title=Ledger anchor::Early warning:');
      expect(at6.summary).toBe('');

      const at7 = runForLag(7);
      expect(at7.proc.status).toBe(0);
      expect(at7.proc.stdout).toContain(
        '::warning title=Ledger anchor::Early warning: 7 day(s) behind'
      );
      expect(at7.summary).toContain('**7 day(s) behind**');

      const at13 = runForLag(13);
      expect(at13.proc.status).toBe(0);
      expect(at13.proc.stdout).toContain(
        '::warning title=Ledger anchor::Early warning: 13 day(s) behind'
      );
      expect(at13.summary).toContain('**13 day(s) behind**');

      const at14 = runForLag(14);
      expect(at14.proc.status).toBe(1);
      expect(at14.proc.stdout).toContain('::error title=Ledger anchor::14 day(s) behind');
      expect(at14.proc.stdout).not.toContain('Early warning:');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
