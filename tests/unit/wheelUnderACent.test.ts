/**
 * A PRIZE WORTH LESS THAN A CENT LOCKS NOBODY OUT (2026-12-24).
 *
 * On 2026-12-21 a player spun one diamond and landed on 0.5x: half a cent, which the
 * sealed rounding draw made nothing. The page held every chip prize to be above zero, so
 * it refused that one receipt. The whole history read as empty, and the saved spin was
 * replayed and refused on every visit, so the player could not spin again. The receipts
 * are production's, with every id replaced; the first is that spin.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import receipts from '../fixtures/diamond-spins/wheel-under-a-cent-receipts.json';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('../../src/lib/supabase', () => ({ supabase: { rpc } }));
import service, { parseWheelSpinReceipt } from '../../src/services/DiamondWheelService';
import { assertWheelReceipt } from '../../src/utils/wheelPendingSpin';

type Raw = Record<string, unknown> & { outcome: Record<string, unknown>; club_id: string };
const all = () => structuredClone(receipts) as unknown as Raw[];
const zero = () => all()[0];
beforeEach(() => rpc.mockReset());

describe('a prize worth less than a cent', () => {
  it('is the spin that locked the player out', () => {
    expect(zero().entry_value_diamonds).toBe(1);
    expect(zero().outcome).toMatchObject({ kind: 'chips', multiplier: 0.5, amount: 0 });
  });

  it('reads as the answer it is', () => {
    expect(parseWheelSpinReceipt(zero()).outcome.amount).toBe(0);
  });

  it('settles the saved spin that kept being sent again', () => {
    const raw = zero();
    const f = raw.fairness as Record<string, string>;
    expect(() =>
      assertWheelReceipt(parseWheelSpinReceipt(raw), {
        userId: 'player',
        clubId: raw.club_id,
        mode: 'paid',
        commitId: f.commit_id,
        commitHash: f.server_seed_hash,
        clientSeed: f.client_seed,
        ticketId: null,
        contractVersion: 6,
        entryDiamonds: 1,
      })
    ).not.toThrow();
  });

  it.each([
    ['a prize of a cent or more', { entry_value_diamonds: 2, player_cost_diamonds: 2 }, {}],
    ['an ordinary spin', { entry_value_diamonds: 100, player_cost_diamonds: 100 }, {}],
    ['a prize that says it was worth something', {}, { value_chips: 0.01 }],
    ['a negative prize', {}, { amount: -0.01 }],
  ])('and nothing else may pay nothing: %s', (_name, over, outcome) => {
    const raw = { ...zero(), ...over, outcome: { ...zero().outcome, ...outcome } };
    expect(() => parseWheelSpinReceipt(raw)).toThrow();
  });
});

describe('one spin that cannot be read', () => {
  it('leaves the others in the history, and is handed over to be said and reported', async () => {
    const rows = all();
    rows[1].outcome = { ...rows[1].outcome, amount: 'broken' };
    rpc.mockResolvedValue({ data: rows, error: null });
    const unread: unknown[] = [];
    const spins = await service.history(rows[0].club_id, 25, (error) => unread.push(error));
    expect(spins.map((s) => s.created_at)).toEqual(
      rows.filter((_, i) => i !== 1).map((r) => r.created_at)
    );
    expect(unread).toHaveLength(1);
    // The code the error log files it under: the same one a refused spin has.
    expect((unread[0] as Error).name).toBe('WheelReceiptUnverified');
  });

  it('still fails a caller that does not take it', async () => {
    const rows = all();
    rows[1].outcome = { ...rows[1].outcome, amount: 'broken' };
    rpc.mockResolvedValue({ data: rows, error: null });
    await expect(service.history(rows[0].club_id)).rejects.toThrow();
  });
});
