import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import React from 'react';
import { isPlatformFrozenError, PLATFORM_FROZEN_MESSAGE } from '../../src/utils/platformFrozen';
import { safeErrorMessage } from '../../src/utils/safeErrorMessage';

const mockGetSession = vi.fn();
const mockRpc = vi.fn();
const mockEmit = vi.fn();
const mockReserveOp = vi.fn();
const mockAckOp = vi.fn();
const mockBbjDetail = vi.fn();
const mockRakeDetail = vi.fn();
const mockBbjBackupTransfer = vi.fn();

vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    auth: {
      getSession: (...args: unknown[]) => mockGetSession(...args),
    },
    rpc: (...args: unknown[]) => mockRpc(...args),
  },
}));

vi.mock('../../src/core/MasterBus', () => ({
  masterBus: {
    emit: (...args: unknown[]) => mockEmit(...args),
    subscribe: vi.fn(() => () => {}),
    subscribeDebounced: vi.fn(() => () => {}),
  },
}));

vi.mock('../../src/hooks/useAuthUser', () => ({
  useAuthUser: () => ({ user: { id: '11111111-1111-4111-8111-111111111111' } }),
}));

vi.mock('../../src/services/UnionWalletRecovery', () => ({
  reserveDurableUnionWalletOperation: (...args: unknown[]) => mockReserveOp(...args),
  acknowledgeDurableUnionWalletOperation: (...args: unknown[]) => mockAckOp(...args),
  unionWalletIntentSignature: vi.fn(() => 'sig'),
}));

vi.mock('../../src/components/union/UnionTreasuryLog', () => ({
  default: () => React.createElement('div', { 'data-testid': 'treasury-log' }),
}));

describe('UnionApiService duplicate, freeze, and idempotencyKey hardening', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
    mockGetSession.mockResolvedValue({
      data: { session: { access_token: 'test-token' } },
      error: null,
    });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('forwards explicit idempotencyKey on bbjBackupTransfer and moveRakeToChips', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      status: 200,
      json: async () => ({ success: true, message: 'OK' }),
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const { unionApi } = await import('../../src/services/UnionApiService');
    const opA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const opB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

    await unionApi.bbjBackupTransfer('u-1', 25.58, 'main', 'topup', opA);
    await unionApi.moveRakeToChips('u-1', 10.25, 'move', opB);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][1].headers['X-Idempotency-Key']).toBe(opA);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({
      action: 'bbj_backup_transfer',
      amount: 25.58,
      destination: 'main',
    });
    expect(fetchMock.mock.calls[1][1].headers['X-Idempotency-Key']).toBe(opB);
  });

  it('marks 409 confirmed DB duplicates as duplicate+definitive while keeping in-flight 409 ambiguous', async () => {
    const { unionApi } = await import('../../src/services/UnionApiService');

    // Confirmed duplicate with explicit flag
    globalThis.fetch = vi.fn().mockResolvedValue({
      status: 409,
      json: async () => ({
        success: false,
        duplicate: true,
        error: 'This transfer was already processed',
      }),
    }) as unknown as typeof fetch;

    await expect(
      unionApi.bbjBackupTransfer('u-1', 25.58, 'main', undefined, 'op-1')
    ).rejects.toMatchObject({
      status: 409,
      duplicate: true,
      definitive: true,
    });

    // Legacy 409 "already processed" without duplicate boolean
    globalThis.fetch = vi.fn().mockResolvedValue({
      status: 409,
      json: async () => ({
        success: false,
        error: 'This funding was already processed',
      }),
    }) as unknown as typeof fetch;

    await expect(unionApi.fundBbjPool('u-1', 10, undefined, 'op-2')).rejects.toMatchObject({
      status: 409,
      duplicate: true,
      definitive: true,
    });

    // In-flight 409 from idempotency middleware MUST remain non-duplicate & non-definitive
    globalThis.fetch = vi.fn().mockResolvedValue({
      status: 409,
      json: async () => ({
        success: false,
        error: 'Duplicate request is currently processing. Please wait.',
      }),
    }) as unknown as typeof fetch;

    await expect(unionApi.sendToClub('u-1', 'c-1', 10, undefined, 'op-3')).rejects.toMatchObject({
      status: 409,
      duplicate: false,
      definitive: false,
    });
  });

  it('preserves platform_frozen reason on 503 while leaving definitive=false', async () => {
    const { unionApi } = await import('../../src/services/UnionApiService');
    globalThis.fetch = vi.fn().mockResolvedValue({
      status: 503,
      json: async () => ({
        success: false,
        error: 'platform_frozen',
        retryable: true,
      }),
    }) as unknown as typeof fetch;

    try {
      await unionApi.sendToClub('u-1', 'c-1', 25.58, undefined, 'op-4');
      throw new Error('should have rejected');
    } catch (err: any) {
      expect(err.status).toBe(503);
      expect(err.definitive).toBe(false);
      expect(err.duplicate).toBe(false);
      expect(isPlatformFrozenError(err)).toBe(true);
    }
  });
});

describe('UnionTreasuryDetailModal durable op_id, exact-cent, duplicate recovery & notice preservation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockBbjDetail.mockResolvedValue({
      poolId: 'pool-1',
      banks: { main: 500, backup: 123.45 + 1e-13, promo: 100, total: 723.45 },
      splitPct: { main: 50, backup: 25, promo: 25 },
      allocatedLifetime: 1000,
      updatedAt: '2026-12-13T00:00:00Z',
      creditedBy: [],
      byDay: [],
      transactions: [],
    });
    mockRakeDetail.mockResolvedValue({
      balance: 100,
      updatedAt: '2026-12-13T00:00:00Z',
      windowDays: 30,
      ledger: null,
      drift: 0,
      byDay: [],
      byClub: [],
      transactions: [],
    });
    mockReserveOp.mockResolvedValue('op-backup-uuid-1');
    mockAckOp.mockResolvedValue(undefined);
  });

  it('uses exact cents, preserves notice across reload, isolates throwing onMoved, and handles 409 duplicate cleanly', async () => {
    const unionApiMod = await import('../../src/services/UnionApiService');
    const detailSpy = vi
      .spyOn(unionApiMod.default, 'bbjDetail')
      .mockImplementation((...args) => mockBbjDetail(...args));
    const xferSpy = vi
      .spyOn(unionApiMod.default, 'bbjBackupTransfer')
      .mockImplementation((...args) => mockBbjBackupTransfer(...args));

    const { default: UnionTreasuryDetailModal } =
      await import('../../src/components/union/UnionTreasuryDetailModal');
    const onMoved = vi.fn(() => {
      throw new Error('parent refresh boom');
    });

    render(
      React.createElement(UnionTreasuryDetailModal, {
        isOpen: true,
        onClose: vi.fn(),
        unionId: 'union-1',
        mode: 'backup',
        onMoved,
      })
    );

    const input = (await screen.findByLabelText('Amount To Move')) as HTMLInputElement;
    expect(input.min).toBe('0.01');

    // Max button must emit exact cents (123.45), never 123.45000000000001
    fireEvent.click(screen.getByRole('button', { name: 'Move The Whole Backup' }));
    expect(input.value).toBe('123.45');

    // Sub-cent input is refused before calling reserve or API
    fireEvent.change(input, { target: { value: '10.005' } });
    fireEvent.click(screen.getByRole('button', { name: 'Move Funds' }));
    expect(
      await screen.findByText(/Enter The Amount As Digits, With Up To Two Decimals/i)
    ).toBeTruthy();
    expect(mockReserveOp).not.toHaveBeenCalled();

    // Valid exact-cent move succeeds, acknowledges opId, keeps confirmation banner even after reload & throwing onMoved
    mockBbjBackupTransfer.mockResolvedValueOnce({
      success: true,
      message: '25.58 moved from backup to the main jackpot',
    });
    fireEvent.change(input, { target: { value: '25.58' } });
    fireEvent.click(screen.getByRole('button', { name: 'Move Funds' }));

    await waitFor(() => {
      expect(mockBbjBackupTransfer).toHaveBeenCalledWith(
        'union-1',
        25.58,
        'main',
        undefined,
        'op-backup-uuid-1'
      );
    });
    expect(mockAckOp).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('25.58 moved from backup to the main jackpot')).toBeTruthy();
    expect(onMoved).toHaveBeenCalledTimes(1);

    // Transient 503 platform_frozen preserves opId (does NOT ack) and shows PLATFORM_FROZEN_MESSAGE
    const frozenErr = Object.assign(new Error('platform_frozen'), {
      status: 503,
      reason: 'platform_frozen',
      definitive: false,
      duplicate: false,
    });
    mockBbjBackupTransfer.mockRejectedValueOnce(frozenErr);
    fireEvent.change(input, { target: { value: '12.34' } });
    fireEvent.click(screen.getByRole('button', { name: 'Move Funds' }));
    expect(await screen.findByText(PLATFORM_FROZEN_MESSAGE)).toBeTruthy();
    expect(mockAckOp).toHaveBeenCalledTimes(1); // still 1 — not acknowledged on 503!

    // Retry receiving 409 duplicate acknowledges opId cleanly and refreshes balances
    const dupErr = Object.assign(new Error('This transfer was already processed'), {
      status: 409,
      definitive: true,
      duplicate: true,
    });
    mockBbjBackupTransfer.mockRejectedValueOnce(dupErr);
    fireEvent.click(screen.getByRole('button', { name: 'Move Funds' }));
    expect(
      await screen.findByText('This Transfer Was Already Processed. Refreshing Jackpot Balances.')
    ).toBeTruthy();
    expect(mockAckOp).toHaveBeenCalledTimes(2);

    detailSpy.mockRestore();
    xferSpy.mockRestore();
  });

  it('production mode (DEV=false) preserves Outcome Not Yet Confirmed on ambiguous 5xx failures and never reports Refused', async () => {
    vi.stubEnv('DEV', false);
    try {
      const outcomeUnknown =
        'Outcome Not Yet Confirmed. Repeat The Same Move To Confirm It. It Cannot Run Twice.';
      expect(safeErrorMessage(new Error(outcomeUnknown), 'The Action Was Refused.')).toBe(
        outcomeUnknown
      );
      expect(
        safeErrorMessage(
          Object.assign(new Error('Union API request failed (HTTP 502)'), {
            status: 502,
            definitive: false,
          }),
          outcomeUnknown
        )
      ).toBe(outcomeUnknown);

      const modalSrc = readFileSync(
        join(__dirname, '..', '..', 'src', 'components', 'union', 'UnionWalletModal.tsx'),
        'utf8'
      );
      expect(modalSrc).toContain(outcomeUnknown);
      expect(modalSrc).not.toContain('Confirm It; It Cannot Run Twice.');
      expect(modalSrc).toContain("safeErrorMessage(err, 'The Action Was Refused.')");
      expect(modalSrc).toContain('safeErrorMessage(err, UNION_OUTCOME_UNKNOWN)');

      const { default: unionApi } = await import('../../src/services/UnionApiService');
      const { default: UnionTreasuryDetailModal } =
        await import('../../src/components/union/UnionTreasuryDetailModal');
      const detailSpy = vi.spyOn(unionApi, 'bbjDetail').mockImplementation(mockBbjDetail);
      const xferSpy = vi.spyOn(unionApi, 'bbjBackupTransfer').mockRejectedValueOnce(
        Object.assign(new Error('Union API request failed (HTTP 502)'), {
          status: 502,
          definitive: false,
          duplicate: false,
        })
      );

      render(<UnionTreasuryDetailModal isOpen onClose={vi.fn()} unionId="union-1" mode="backup" />);
      const input = (await screen.findByLabelText('Amount To Move')) as HTMLInputElement;
      fireEvent.change(input, { target: { value: '15.25' } });
      fireEvent.click(screen.getByRole('button', { name: 'Move Funds' }));

      const notice = await screen.findByText(/Outcome Not Yet Confirmed/i);
      expect(notice.textContent).not.toMatch(/Failed|Refused/i);
      expect(mockAckOp).not.toHaveBeenCalled();

      detailSpy.mockRestore();
      xferSpy.mockRestore();
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
