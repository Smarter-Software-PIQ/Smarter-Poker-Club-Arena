/**
 * WHEEL CONTRACT 7 IN THE BROWSER, against receipts the real SQL functions wrote.
 *
 * tests/fixtures/diamond-spins-contract-7.json is the output of the contract 7
 * migration on the isolated accounting database (tests/sql/diamond-spins-contract-seven.sql
 * deals the same doors), so a field the server renames fails here.
 */
import { describe, expect, it, vi } from 'vitest';
vi.mock('../../src/lib/supabase', () => ({ supabase: { rpc: vi.fn() } }));
import fixture from '../fixtures/diamond-spins-contract-7.json';
import { supabase } from '../../src/lib/supabase';
import DiamondWheelService, { parseWheelSpinReceipt } from '../../src/services/DiamondWheelService';
import {
  WheelBonusEntryService,
  parseBonusGuarantee,
  type EarnedGameAward,
} from '../../src/services/WheelBonusEntryService';
import {
  parsePlinkoBonus,
  parsePlinkoProgress,
  validateBonusReceipt,
  type BonusGame,
} from '../../src/services/DiamondBonusService';
import { parseChoiceRound, parseChoiceState } from '../../src/services/DiamondChoiceService';
import { normaliseCrash } from '../../src/services/DiamondGamesService';
import { validateCrashSettlement } from '../../src/utils/crashReceipt';
import { assertWheelReceipt } from '../../src/utils/wheelPendingSpin';
import { verifyWheelReceiptFairness } from '../../src/utils/wheelFairness';
import { assertWheelCardPick } from '../../src/utils/wheelAward';
import { ceilingLabel, playOutMs, sealedCrashRound, sealedRound } from '../../src/utils/sealedGame';

type Json = Record<string, unknown>;
const fx = fixture as unknown as Record<string, Json>;
const copy = (v: Json) => JSON.parse(JSON.stringify(v)) as Json;
const rpc = vi.mocked(supabase.rpc) as unknown as ReturnType<typeof vi.fn>;
/** Any key that would tell a player a chance, at any depth, carrying a value. */
const ODDS =
  /"(weight|weights|weight_total|probability|eligible_ords|spec_rtp|realized_rtp|hit_rate|sd_chips|chip_share|house_share|crash_return_ppm)":(?!null)/;
const SPINS = Object.keys(fx).filter((k) => k.startsWith('spin_'));
const PLAYS: [string, BonusGame][] = [
  ['crash', 'crash'],
  ['crash_floor', 'crash'],
  ['crash_super', 'crash'],
  ['crossing', 'crossing'],
  ['crossing_one', 'crossing'],
  ['mines', 'mines'],
  ['mines_top', 'mines'],
  ['plinko', 'plinko'],
  ['plinko_super', 'plinko'],
];

describe('wheel contract 7', () => {
  it('sends a player no odds in any payload', () => {
    for (const [name, value] of Object.entries(fx)) {
      if (name === 'returns') continue; // the owners' panel
      expect(ODDS.test(JSON.stringify(value)), name).toBe(false);
    }
  });

  it('reads the state, and promises 50x only when the server does', async () => {
    rpc.mockResolvedValueOnce({ data: fx.state_full, error: null });
    const full = await DiamondWheelService.getStateV2('c', 100);
    expect([full.contract_version, full.min_entry, full.entry_step]).toEqual([7, 2, 2]);
    expect(ceilingLabel(full.headline_cents!)).toBe('50x');
    rpc.mockResolvedValueOnce({ data: fx.state_empty, error: null });
    expect((await DiamondWheelService.getStateV2('c', 100)).headline_cents).toBeNull();
    const odd = copy(fx.state_full);
    odd.max_entry = 101;
    rpc.mockResolvedValueOnce({ data: odd, error: null });
    await expect(DiamondWheelService.getStateV2('c', 100)).rejects.toThrow();
  });

  it.each(SPINS)('accepts the %s receipt and its request, and nothing altered', async (name) => {
    const raw = fx[name];
    const receipt = parseWheelSpinReceipt(raw);
    assertWheelReceipt(receipt, {
      userId: 'u',
      clubId: receipt.club_id,
      mode: 'paid',
      commitId: receipt.fairness.commit_id,
      commitHash: receipt.fairness.server_seed_hash,
      clientSeed: receipt.fairness.client_seed,
      ticketId: null,
      contractVersion: 7,
      entryDiamonds: 100,
    });
    expect((await verifyWheelReceiptFairness(receipt)).fair).toBe(true);
    const seed = parseWheelSpinReceipt(raw);
    seed.fairness.server_seed = 'f'.repeat(64);
    expect((await verifyWheelReceiptFairness(seed)).fair).toBe(false);
    const refuse = (change: (r: Json) => void) => {
      const bad = copy(raw);
      change(bad);
      expect(() => parseWheelSpinReceipt(bad)).toThrow();
    };
    refuse((r) => ((r.fairness as Json).checked = false));
    refuse((r) => (r.entry_value_diamonds = 101));
    refuse((r) => ((r.outcome as Json).amount = 9999));
    refuse((r) => ((r.segments as Json[]).length = 11));
    if (receipt.bonus) refuse((r) => ((r.bonus as Json).base_diamonds = 4000));
    else refuse((r) => (r.bonus = fx.spin_crash.bonus));
  });

  it('turns the diamond card exactly as before', () => {
    const pick = fx.pick as unknown as Parameters<typeof assertWheelCardPick>[0];
    expect(() => assertWheelCardPick(pick, pick.award_id, 2)).not.toThrow();
  });

  it('spins every mode through the contract 7 door', async () => {
    for (const mode of ['paid', 'welcome', 'daily_bonus'] as const) {
      rpc.mockResolvedValueOnce({ data: { ok: false, error: 'x' }, error: null });
      await DiamondWheelService.spinV2({
        contractVersion: 7,
        clubId: 'c',
        commitId: 'k',
        clientSeed: 's',
        entryDiamonds: 100,
        mode,
        ticketId: null,
      });
      expect(rpc.mock.lastCall![0]).toBe('fn_wheel_spin_v7');
    }
  });
});

describe('a sealed game', () => {
  const awardOf = (name: string) => fx[`quote_${name}`].award as unknown as EarnedGameAward;
  const stateOf = (name: string) => fx[`quote_${name}`].game_state as Json;

  it.each(PLAYS)('quotes %s with its guarantee and its own ceiling', async (name, game) => {
    const award = awardOf(name);
    rpc.mockResolvedValueOnce({ data: fx[`quote_${name}`], error: null });
    const state = await WheelBonusEntryService.state(
      award.club_id,
      game,
      false,
      undefined,
      award.id
    );
    const quote = state.quote!;
    expect(quote.minimumPayoutChips).toBe(award.base_diamonds * 0.015);
    expect(quote.sealed!.ceilingCents).toBe(award.cap_cents);
    expect(quote.sealed!.ladderCents[0]).toBe(150);
    expect(state.gameState === null).toBe(game !== 'plinko');
    for (const change of [
      (g: Json) => (g.wheel_minimum_payout_chips = 0.5),
      (g: Json) => (g.cap_cents = 6000),
      (g: Json) => ((g.ladder_cents as number[])[0] = 140),
      (g: Json) => (g.payout_version = 4),
      (g: Json) => (g.bet_diamonds = 7),
    ]) {
      const bad = copy(stateOf(name));
      change(bad);
      expect(() => parseBonusGuarantee(bad, award, game)).toThrow('Could Not Be Quoted');
    }
  });

  it.each(PLAYS)('settles %s from its receipt and refuses a changed one', (name, game) => {
    const award = awardOf(name);
    const raw = fx[`play_${name}`];
    const proof = (game === 'crash' ? raw.fairness : raw) as Json;
    const input = {
      clubId: award.club_id,
      game,
      budget: {
        base: award.base_diamonds,
        doubled: false,
        denomination: game === 'plinko' ? (raw.diamonds_per_drop as number) : null,
        award: {
          id: award.id,
          entryDiamonds: award.entry_diamonds,
          boostMultiplier: award.boost_multiplier as 1 | 2,
        },
      },
      commitId: proof.commit_id as string,
      serverSeedHash: proof.server_seed_hash as string,
      seed: proof.client_seed as string,
      ...(game === 'plinko' ? { tableVersion: 8 } : {}),
      ...(game === 'crossing' ? { mode: 'road', maxSteps: 12 } : {}),
      ...(game === 'mines' ? { mode: '6', maxSteps: 8 } : {}),
      ...(game === 'crash' ? { autoCashoutCents: null } : {}),
    };
    expect(() => validateBonusReceipt(input, copy(raw))).not.toThrow();
    const bad = copy(raw);
    if (game === 'crash') (bad.outcome as Json).payout_chips = 0.5;
    else bad.payout_chips = 0.5;
    expect(() => validateBonusReceipt(input, bad)).toThrow();
    const under = copy(raw);
    under.wheel_minimum_payout_chips = 0.1;
    expect(() => validateBonusReceipt(input, under)).toThrow();
    if (game === 'plinko') return expect(sealedRound(raw)).toBeNull();
    const round = sealedRound(raw)!;
    expect(round.awardId).toBe(award.id);
    expect(round.payoutChips).toBeGreaterThanOrEqual(award.base_diamonds * 0.015);
    if (game === 'crash') {
      expect(() => validateCrashSettlement(raw, round.id)).not.toThrow();
      expect(sealedCrashRound(normaliseCrash(raw))).toEqual(round);
      expect(playOutMs(round, 1500)).toBeGreaterThan(8000);
    } else {
      expect(parseChoiceRound(copy(raw)).payout_chips).toBe(round.payoutChips);
      expect(playOutMs(round, 1500)).toBe(round.picked.length * 1500);
      // The last move shown is the prize paid, and it never lands on a mine.
      expect(Math.abs(round.prizes[round.picked.length - 1] - round.payoutChips)).toBeLessThan(
        0.011
      );
      const lost = copy(raw);
      lost.status = 'lost';
      expect(() => parseChoiceRound(lost)).toThrow();
    }
  });

  it('reads a sealed round in the history beside older ones', () => {
    for (const game of ['crossing', 'mines'] as const) {
      const v = fx[`choice_state_${game}`];
      const state = parseChoiceState(copy(v), awardOf(game).club_id, game);
      const versions = state.history.map((r) => r.payout_version);
      expect(versions).toContain(game === 'crossing' ? 10 : 11);
      expect(versions.some((n) => (n ?? 0) < 10)).toBe(true);
    }
  });

  it('releases a sealed Plinko batch drop by drop', () => {
    const begin = parsePlinkoProgress(copy(fx.staged_begin));
    const two = parsePlinkoProgress(copy(fx.staged_two));
    const done = parsePlinkoProgress(copy(fx.staged_done));
    expect([begin.released_count, two.released_count, done.complete]).toEqual([1, 2, true]);
    expect(done.payout_chips).toBeGreaterThanOrEqual(1.5);
    expect(parsePlinkoBonus(copy(fx.play_plinko)).table_version).toBe(8);
    const low = copy(fx.play_plinko);
    (low.multipliers_cents as number[])[8] = 100;
    expect(() => parsePlinkoBonus(low)).toThrow();
  });
});
