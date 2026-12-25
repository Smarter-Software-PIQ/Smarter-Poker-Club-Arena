import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { liftFunction } from '../helpers/liftFunction';

const read = (file: string) => readFileSync(path.join(process.cwd(), file), 'utf8');
const code = (source: string) =>
  source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '');

describe('Tournament Ticket Vault', () => {
  const cashier = code(read('src/pages/CashierTradePage.tsx'));

  it('reads and labels the immutable redemption mode', () => {
    expect(cashier).toContain(
      ".select('id, holder_id, issued_by, value, note, status, redemption_mode, created_at')"
    );
    expect(cashier).toContain("t.redemptionMode === 'tournament_entry_only'");
    expect(cashier).toContain('Tournament Entry Ticket');
    expect(cashier).toContain('Entry Only');
  });

  it('never exposes wallet Redeem or Cancel controls for an entry-only ticket', () => {
    expect(
      cashier.match(/t\.redemptionMode === 'wallet_chips' &&\s+t\.status === 'issued'/g)
    ).toHaveLength(2);
  });

  /* THE REAL HANDLER RUNS (2026-12-24): a guard that is written down but sits
     after the payout, or forgets to return, passed the search this replaces. */
  const act = async (redemptionMode: string, action: 'redeem' | 'cancel') => {
    const rpc = vi.fn(async () => ({ data: { success: true }, error: null }));
    const cancelTicketDoor = vi.fn(async () => ({
      data: { success: true },
      error: null,
      reasonKept: true,
    }));
    const toast = { error: vi.fn(), success: vi.fn(), info: vi.fn() };
    const no = () => undefined;
    await liftFunction<(row: unknown, action: string, reason: string) => Promise<void>>(
      'src/pages/CashierTradePage.tsx',
      'actOnTicket',
      {
        toast,
        supabase: { rpc },
        cancelTicketDoor,
        requireOnline: () => true,
        ticketActingRef: { current: false },
        ticketReasonError: () => null,
        captureCashierActionView: () => () => true,
        setTicketActingId: no,
        setTakeBackId: no,
        setTakeBackReason: no,
        fmt: String,
        masterBus: { emit: no },
        user: { id: 'u' },
        announceTicketsChanged: no,
        loadBankBalance: no,
        loadHeldTicketCount: no,
        loadTickets: no,
        loadTicketBook: no,
        reportError: no,
        isMounted: { current: true },
      }
    )({ id: 'ticket-1', value: 50, redemptionMode }, action, 'Wrong Player');
    return { moved: rpc.mock.calls.length + cancelTicketDoor.mock.calls.length, toast };
  };

  it.each(['redeem', 'cancel'] as const)(
    'an entry-only ticket can never %s into a wallet, even when the handler is called directly',
    async (action) => {
      const entryOnly = await act('tournament_entry_only', action);
      expect(entryOnly.moved).toBe(0);
      expect(entryOnly.toast.success).not.toHaveBeenCalled();
      expect(entryOnly.toast.error).toHaveBeenCalledOnce();
      // The same call on a chip ticket does reach the server.
      expect((await act('wallet_chips', action)).moved).toBe(1);
    }
  );

  it('does not repeat the obsolete one-minute unregister warning', () => {
    const dialog = read('src/components/tournament/signUpDialog.tsx');
    expect(dialog).not.toMatch(/cannot unregister within 1 minute/i);
    expect(dialog).toContain('You Can Unregister Any Time Before The Tournament Starts');
  });
});
