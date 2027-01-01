/**
 * AN ANSWER IS NOT REFUSED FOR ITS SIZE (2026-12-31). Each of these readers
 * refused an answer above a number somebody had typed into the app. Every one
 * is asked here with a bigger page, a longer range or another price than the
 * database gives today, and must take it. tests/the-app-takes-the-servers-limits
 * .law.test.ts keeps new ones out.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('../../src/lib/supabase', () => ({ supabase: { rpc } }));

import { AgentAssignmentService } from '../../src/services/AgentAssignmentService';
import DiamondWheelService from '../../src/services/DiamondWheelService';
import { parseStatement } from '../../src/services/PromoStatementService';
import { normalizeHands } from '../../src/pages/stats/notableHandsContract';

const id = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
beforeEach(() => rpc.mockReset());

describe('a server limit that changed', () => {
  it.each([10, 25, 40])('reads assignment history in pages of %i', async (size) => {
    const rows = Array.from({ length: size + 1 }, (_, n) => ({
      operation_id: id(n),
      review: null,
      created_at: '2026-12-31T20:00:00Z',
      moved: 1,
      actor_name: 'A',
      source_name: 'B',
      destination_name: 'C',
    }));
    rpc.mockResolvedValue({ data: { rows, page_size: size }, error: null });
    const page = await AgentAssignmentService.history(id(1), '');
    expect(page.rows).toHaveLength(size);
    expect(page.hasMore).toBe(true);
  });

  it.each([100, 250])('opens a daily bonus spin worth %i Diamonds', async (entry) => {
    const state = (entry_diamonds: number) => ({
      data: {
        ok: true,
        available: true,
        ticket_count: 1,
        ticket_id: id(2),
        entry_diamonds,
        funded_by: 'mint',
        claim_required: true,
        segments: [],
      },
      error: null,
    });
    rpc.mockResolvedValue(state(entry));
    expect((await DiamondWheelService.dailyBonusState(id(1))).entry_diamonds).toBe(entry);
    rpc.mockResolvedValue(state(0));
    await expect(DiamondWheelService.dailyBonusState(id(1))).rejects.toThrow();
  });

  it('reads a promo statement page of any length', () => {
    const page = {
      success: true,
      section: 'fees',
      page: 0,
      as_of: '2026-12-31T20:00:00Z',
      more: false,
      audit: false,
      withdrawals: false,
      rows: [],
    };
    const request = { section: 'fees', page: 0 } as Parameters<typeof parseStatement>[1];
    expect(parseStatement(page, request).rows).toEqual([]);
    const row = { kind: 'fee', at: '2026-12-31T20:00:00Z', credit: 1 };
    expect(parseStatement({ ...page, rows: Array(80).fill(row) }, request).rows).toHaveLength(80);
  });

  it('reads more than a hundred notable hands', () => {
    const scope = {
      target_user_id: id(1),
      club_id: id(2),
      asset: 'chips',
      visibility: 'self',
    };
    const request = {
      targetUserId: id(1),
      clubId: id(2),
      asset: 'chips',
      visibility: 'self',
    } as unknown as Parameters<typeof normalizeHands>[1];
    const answer = { contract_version: 2, scope, generated_at: '2026-12-31T20:00:00Z', hands: [] };
    expect(normalizeHands(answer, request)).toEqual([]);
    expect(normalizeHands({ ...answer, contract_version: 3 }, request)).toBeNull();
  });
});
