/**
 * THE WAY BACK TO CONTRACT 6 STILL WORKS FOR A PLAYER, WITH NO ODDS SENT.
 *
 * The answers below are the real functions' own, recorded by
 * the SQL proof of the server half (diamond-spins-send-no-odds) after the written rollback
 * (scripts/ops/diamond-spins-contract-seven-rollback.sql). They carry no weight, no
 * chance and no return, and every door of the client has to take them: the wheel's
 * state, a spin of every kind, the history, a won game, a finished Crash round.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import answers from '../fixtures/diamond-spins/contract-6-answers-without-odds.json';
import v6 from '../fixtures/diamond-spins/wheel-v6-postgres-receipts.json';
const rpc = vi.hoisted(() => vi.fn());
vi.mock('../../src/lib/supabase', () => ({ supabase: { rpc } }));
import service, { parseWheelSpinReceipt } from '../../src/services/DiamondWheelService';
import {
  parseBonusGuarantee,
  type EarnedGameAward,
} from '../../src/services/WheelBonusEntryService';
import { parsePlinkoBonus } from '../../src/services/DiamondBonusService';
import { parseChoiceRound } from '../../src/services/DiamondChoiceService';
import { verifyWheelReceiptFairness } from '../../src/utils/wheelFairness';
import { assertWheelReceipt } from '../../src/utils/wheelPendingSpin';
import { validateCrashSettlement } from '../../src/utils/crashReceipt';

const PLAYER = 'd1000000-0000-4000-8000-000000000005';
const recorded = answers as unknown as Record<string, Record<string, any>>;
const state = recorded.state;
const GAMES = ['plinko', 'crash', 'crossing', 'mines'] as const;
const receipts = Object.fromEntries(
  Object.entries(recorded).filter(([kind]) => kind !== 'state' && !kind.startsWith('game-'))
);
const spins = Object.entries(receipts);
const ODDS =
  /^(weights?|weight_total|probability|eligible_ords|spec_rtp|realized_rtp|crash_return_ppm)$/;

function oddsIn(value: unknown, at = ''): string[] {
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([k, v]) => [
    ...(ODDS.test(k) && v !== null ? [`${at}.${k}`] : []),
    ...oddsIn(v, `${at}.${k}`),
  ]);
}

beforeEach(() => rpc.mockReset());

describe('contract 6 without its odds', () => {
  it('the recorded answers carry none, and cover chips, an Upgrade and all four games', () => {
    expect(oddsIn(answers)).toEqual([]);
    expect(Object.keys(receipts).sort()).toEqual(
      expect.arrayContaining([
        'bonus-crash',
        'bonus-crossing',
        'bonus-mines',
        'bonus-plinko',
        'chips',
      ])
    );
    expect(Object.keys(receipts).some((k) => k.startsWith('upgrade-'))).toBe(true);
  });

  it('the wheel opens', async () => {
    rpc.mockResolvedValue({ data: state, error: null });
    const opened = await service.getStateV2(state.club_id, 100);
    expect(opened.contract_version).toBe(6);
    expect(opened.segments).toHaveLength(12);
    expect(opened.upgrade_segments).toHaveLength(8);
  });

  it.each(spins)('%s spins, is confirmed and is checked', async (_kind, raw) => {
    rpc.mockResolvedValue({ data: raw, error: null });
    const input = {
      clubId: raw.club_id,
      commitId: raw.fairness.commit_id,
      clientSeed: raw.fairness.client_seed,
      entryDiamonds: 100,
      mode: 'paid' as const,
      ticketId: null,
    };
    const spin = await service.spinV2({ ...input, contractVersion: 6 } as Parameters<
      typeof service.spinV2
    >[0]);
    assertWheelReceipt(spin, {
      ...input,
      userId: PLAYER,
      commitHash: raw.fairness.server_seed_hash,
      contractVersion: 6,
    });
    expect(spin.outcome).toMatchObject({ kind: raw.outcome.kind, amount: raw.outcome.amount });
    expect((await verifyWheelReceiptFairness(spin)).fair).toBe(true);
  });

  it('the whole history loads', async () => {
    rpc.mockResolvedValue({ data: spins.map(([, raw]) => raw), error: null });
    expect(await service.history(state.club_id, 25)).toHaveLength(spins.length);
  });

  it.each(GAMES)('a won %s is quoted, played and paid', (name) => {
    const { spin, quote, start, move, end } = recorded[`game-${name}`];
    expect(parseWheelSpinReceipt(spin).bonus?.id).toBe(quote.award.id);
    expect(
      parseBonusGuarantee({ ...quote, ...quote.game_state }, quote.award as EarnedGameAward, name)
        .minimumPayoutChips
    ).toBe(1.5);
    if (name === 'plinko')
      return expect(parsePlinkoBonus(end).payout_chips).toBeGreaterThanOrEqual(1.5);
    if (name === 'crash') {
      expect(() => validateCrashSettlement(structuredClone(start), start.round_id)).not.toThrow();
      expect(() => validateCrashSettlement(structuredClone(end), start.round_id)).not.toThrow();
      return expect(end.outcome.payout_chips).toBeGreaterThanOrEqual(1.5);
    }
    expect([start, move, end].map((round) => parseChoiceRound(round).status)).toEqual([
      'open',
      'open',
      'cashed',
    ]);
    expect(end.payout_chips).toBeGreaterThanOrEqual(1.5);
  });

  it('is still refused when it does not hold together', async () => {
    const raw = receipts['bonus-mines'];
    const altered = (edit: (r: Record<string, any>) => void) => {
      const copy = structuredClone(raw);
      edit(copy);
      return copy;
    };
    // The server did not check it, and there are no numbers to walk.
    expect(() => parseWheelSpinReceipt(altered((r) => (r.fairness.checked = false)))).toThrow();
    expect(() => parseWheelSpinReceipt(altered((r) => delete r.fairness.checked))).toThrow();
    // It names a prize the wheel does not hold, or pays another entry's game.
    expect(() => parseWheelSpinReceipt(altered((r) => (r.outcome.multiplier = 4)))).toThrow();
    expect(() => parseWheelSpinReceipt(altered((r) => (r.bonus.base_diamonds = 200)))).toThrow();
    // The seed revealed is not the seed sealed before the spin.
    const seed = parseWheelSpinReceipt(altered((r) => (r.fairness.server_seed = 'f'.repeat(64))));
    expect((await verifyWheelReceiptFairness(seed)).fair).toBe(false);
  });

  it('and until the server stops sending them, a receipt with its numbers is still walked', async () => {
    const stored = Object.values(
      v6.receipts as unknown as Record<string, Record<string, any>>
    ).filter((raw) => raw.spin_id && raw.outcome && raw.fairness);
    expect(stored.length).toBeGreaterThan(8);
    for (const raw of stored) {
      const spin = parseWheelSpinReceipt(raw);
      expect(spin.fairness.checked).not.toBe(true);
      expect((await verifyWheelReceiptFairness(spin)).fair).toBe(true);
      spin.fairness.roll = (spin.fairness.roll + 2 ** 47) % 2 ** 48;
      expect((await verifyWheelReceiptFairness(spin)).fair).toBe(false);
    }
  });

  it('so the published site may say it takes them, where the database can read it', () => {
    // The server half asks the live site for this file before it installs. An older build
    // does not have it, so a site that would refuse the receipts also stops the migration.
    const said = JSON.parse(
      readFileSync(join(__dirname, '../../public/diamond-spins-client.json'), 'utf8')
    );
    expect(said.acceptsReceiptsWithoutOdds).toBe(true);
  });
});
