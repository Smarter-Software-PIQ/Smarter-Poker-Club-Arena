/**
 * The client half of the Cashier ticket book (Dan 2026-12-10): the book's
 * parser never turns an unreadable answer into an empty book, the take-back
 * reason matches the server's rule, a ticket past the owner's daily limit is
 * named instead of reading "Transfer Failed", and the footer's Cashier door
 * counts the tickets waiting in the club, re-reading when the tab returns or
 * the Cashier says a ticket changed hands.
 */
import { act, renderHook, waitFor } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  announceTicketsChanged,
  cleanTicketReason,
  parseTicketBook,
  ticketReasonError,
} from '../../src/services/CashierTicketBook';
import { cashierBatchAcknowledgement, TICKET_LIMIT_MESSAGE } from '../../src/utils/cashierBatch';

const held = vi.hoisted(() => ({ count: 2 as number | null, error: null as unknown, reads: 0 }));
vi.mock('../../src/hooks/useAuthUser', () => ({
  useAuthUser: () => ({ user: { id: '10000000-0000-4000-8000-000000000001' } }),
}));
vi.mock('../../src/lib/supabase', () => {
  const query: Record<string, unknown> = {};
  query.select = () => query;
  query.eq = () => query;
  query.then = (resolve: (value: unknown) => unknown) => {
    held.reads++;
    return Promise.resolve({ count: held.count, error: held.error }).then(resolve);
  };
  return { supabase: { from: () => query, rpc: vi.fn() } };
});

import { useHeldTicketCount } from '../../src/hooks/useHeldTicketCount';

const CLUB = '20000000-0000-4000-8000-000000000002';

describe('the ticket book parser', () => {
  const book = {
    ok: true,
    held_count: 1,
    held_value: '35.00',
    sent_open_count: 0,
    sent_open_value: 0,
    is_owner: false,
    is_management: false,
    club_outstanding_count: null,
    club_outstanding_value: null,
    daily_limit: '50.00',
    limit_applies: true,
    sent_today: '20.00',
    cancel_reasons: [{ ticket_id: 't1', reason: 'Sent By Mistake' }, { ticket_id: 7 }],
  };

  it('reads numbers sent as numeric strings and keeps only well-formed reasons', () => {
    expect(parseTicketBook(book)).toEqual({
      heldCount: 1,
      heldValue: 35,
      sentOpenCount: 0,
      sentOpenValue: 0,
      isOwner: false,
      isManagement: false,
      clubOutstandingCount: null,
      clubOutstandingValue: null,
      dailyLimit: 50,
      limitApplies: true,
      sentToday: 20,
      cancelReasons: { t1: 'Sent By Mistake' },
    });
  });

  it('calls a refused or malformed answer unreadable, never an empty book', () => {
    expect(parseTicketBook({ ok: false, error: 'Not A Member Of This Club' })).toBeNull();
    expect(parseTicketBook({ ...book, held_count: undefined })).toBeNull();
    expect(parseTicketBook([])).toBeNull();
    expect(parseTicketBook(null)).toBeNull();
  });
});

describe('the take-back reason', () => {
  it('collapses spaces the way the server does and enforces 3 to 200 characters', () => {
    expect(cleanTicketReason('  Sent   By  Mistake ')).toBe('Sent By Mistake');
    expect(ticketReasonError(' x ')).toBe('Give A Reason Between 3 And 200 Characters');
    expect(ticketReasonError('a'.repeat(201))).toBe('Give A Reason Between 3 And 200 Characters');
    expect(ticketReasonError('Wrong Player')).toBeNull();
  });
});

describe('a ticket past the daily limit', () => {
  it('is named, not reported as a failed transfer', () => {
    const ack = cashierBatchAcknowledgement(
      [{ user_id: 'u1', success: false, error: 'Transfer Failed', error_code: 'CATL1' }],
      'u1'
    );
    expect(ack).toEqual({ outcome: 'Refused', message: TICKET_LIMIT_MESSAGE });
    expect(TICKET_LIMIT_MESSAGE).not.toMatch(/—/);
  });
});

describe('the footer Cashier door counts waiting tickets', () => {
  beforeEach(() => {
    held.count = 2;
    held.error = null;
    held.reads = 0;
  });

  it('reads the count for the club and re-reads when the Cashier announces a change', async () => {
    const { result } = renderHook(() => useHeldTicketCount(CLUB));
    await waitFor(() => expect(result.current).toBe(2));
    held.count = 0;
    act(() => announceTicketsChanged());
    await waitFor(() => expect(result.current).toBe(0));
  });

  it('re-reads when the tab comes back to the front', async () => {
    const { result } = renderHook(() => useHeldTicketCount(CLUB));
    await waitFor(() => expect(result.current).toBe(2));
    const before = held.reads;
    held.count = 3;
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await waitFor(() => expect(result.current).toBe(3));
    expect(held.reads).toBeGreaterThan(before);
  });

  it('keeps the last known count when a read fails, instead of claiming zero', async () => {
    const { result } = renderHook(() => useHeldTicketCount(CLUB));
    await waitFor(() => expect(result.current).toBe(2));
    held.error = { message: 'network' };
    held.count = null;
    act(() => announceTicketsChanged());
    await waitFor(() => expect(held.reads).toBeGreaterThan(1));
    expect(result.current).toBe(2);
  });

  it('is wired to the Cashier door and announced to assistive technology', () => {
    const nav = readFileSync(
      resolve(__dirname, '../../src/components/club/ClubBottomNav.tsx'),
      'utf8'
    );
    expect(nav).toContain('useHeldTicketCount(resolvedClubId)');
    expect(nav).toMatch(/destination\.key === 'cashier' && heldTickets > 0/);
    expect(nav).toContain('Tickets Ready In The Cashier');
  });

  it('is announced by tournament ticket registration and unregistration ticket returns', () => {
    const tournamentSvc = readFileSync(
      resolve(__dirname, '../../src/services/TournamentService.ts'),
      'utf8'
    );
    expect(tournamentSvc).toContain(
      "import { announceTicketsChanged } from '../hooks/useHeldTicketCount'"
    );
    // Registration with a ticket announces the ticket change directly.
    expect(tournamentSvc).toMatch(/if \(usesTournamentTicket\) \{\s*announceTicketsChanged\(\);/);
    // Both unregisterFromTournament and leaveTournamentSeatAndRefund announce returned tickets.
    const returnMatches = tournamentSvc.match(
      /if \(result\.returnedTicketValue > 0\) \{\s*announceTicketsChanged\(\);/g
    );
    expect(returnMatches?.length).toBeGreaterThanOrEqual(2);
  });

  it('refreshes the Ticket Vault, Tickets key, and footer badge on Send Ticket and redeem/cancel without 100-row truncation', () => {
    const cashier = readFileSync(
      resolve(__dirname, '../../src/pages/CashierTradePage.tsx'),
      'utf8'
    );
    // Server-side ticket book aggregate updates held count and value past loadTickets's 100-row limit.
    expect(cashier).toMatch(
      /setTicketBook\(book\);\s*if \(book\) \{[\s\S]*?setHeldTicketCount\(book\.heldCount\);\s*setHeldTicketValue\(book\.heldValue\);/
    );
    // Redeem/cancel reloads held ticket count explicitly alongside tickets and book.
    expect(cashier).toMatch(
      /announceTicketsChanged\(\);[\s\S]*?void loadHeldTicketCount\(\);\s*void loadTickets\(\);\s*void loadTicketBook\(\);/
    );
    // Send Ticket batch completion announces and reloads ticket state immediately.
    expect(cashier).toMatch(
      /if \(kind === 'ticket'\) \{\s*announceTicketsChanged\(\);\s*void loadHeldTicketCount\(\);\s*void loadTicketBook\(\);\s*if \(tab === 'tickets'\) void loadTickets\(\);/
    );
  });

  it('surfaces club ticket chip liability on the Finance & Risk workspace and refreshes on ticket changes', () => {
    const workspace = readFileSync(
      resolve(__dirname, '../../src/pages/workspaces/ArenaWorkspacePages.tsx'),
      'utf8'
    );
    expect(workspace).toContain("from '../../services/CashierTicketBook'");
    expect(workspace).toContain('readTicketBook(clubId)');
    expect(workspace).toContain('window.addEventListener(TICKETS_CHANGED_EVENT, onChanged)');
    expect(workspace).toContain('ticketBook?.clubOutstandingCount != null');
    expect(workspace).toContain('ticketBook?.clubOutstandingValue != null');
    expect(workspace).toContain('compactChips(ticketBook.clubOutstandingValue!)');
    expect(workspace).toContain("label: 'Tickets Outstanding'");
  });
});
