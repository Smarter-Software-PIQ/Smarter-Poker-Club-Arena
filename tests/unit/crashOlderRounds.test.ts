/**
 * OLDER CRASH ROUNDS OPEN AND VERIFY WITH NO RETURN IN THE BROWSER.
 *
 * The rounds are production's own, booked and lost, of every sealed contract up to 7
 * that has one: contracts 5 to 7 as the server answered them on 2026-12-24, with the
 * wheel's guarantee that funded them, their ids replaced and no player in them; and
 * one that a contract 6 award played after the written way back. Each is taken as the server states it today, with its return, and
 * as it will be stated once the server keeps the return back.
 */
import { describe, expect, it, vi } from 'vitest';
import rounds from '../fixtures/accounting-delivery/diamond-games/historical-rounds-20261223.json';
import funded from '../fixtures/diamond-spins/crash-older-rounds.json';
import wayBack from '../fixtures/diamond-spins/contract-6-answers-without-odds.json';
vi.mock('../../src/lib/supabase', () => ({ supabase: {} }));
import { normaliseCrash } from '../../src/services/DiamondGamesService';
import { crashRoundPaidItsResult, validateCrashSettlement } from '../../src/utils/crashReceipt';
import { statedCrashFloorCents, verifyCrashRound } from '../../src/utils/diamondGamesFairness';
import { verifyCrashRoundAgainstTheLaw } from '../helpers/crashDraw';

type Receipt = Record<string, any>;
const stored = [
  // Before contract 5 a round had no wheel guarantee, and the older reading holds all of it.
  ...(rounds as { t: string; v: number | null; result: Receipt }[])
    .filter((r) => r.t === 'crash' && (r.v ?? 0) < 5)
    .map((r) => r.result),
  ...(funded as Receipt[]),
].map((raw) => ({
  name: `contract ${raw.payout_version ?? 'before versions'} ${raw.status}`,
  raw,
}));
const played = (wayBack as unknown as Record<string, Receipt>)['game-crash'].end as Receipt;
const all = [...stored, { name: 'contract 7 after the way back, crashed', raw: played }];
/** As fn_crash_round_result answers: it adds the clock the stored fixture leaves out. */
const sent = (raw: Receipt, change: Receipt = {}): Receipt => ({
  server_now: '2026-12-23T12:00:00Z',
  ...structuredClone(raw),
  ...change,
});
const check = (raw: Receipt) => {
  const r = normaliseCrash(raw);
  return verifyCrashRound({
    serverSeed: r.fairness.server_seed!,
    serverSeedHash: r.fairness.server_seed_hash,
    clientSeed: r.fairness.client_seed,
    nonce: r.fairness.nonce,
    roll: r.fairness.roll!,
  });
};

describe('older Crash rounds', () => {
  it('cover every sealed contract, booked and lost', () => {
    expect(new Set(stored.map((r) => r.raw.payout_version ?? 0)).size).toBeGreaterThanOrEqual(4);
    expect(new Set(all.map((r) => r.raw.status))).toEqual(new Set(['cashed', 'crashed']));
    expect(stored.some((r) => r.raw.crash_return_ppm != null)).toBe(true);
  });

  for (const [when, change] of [
    ['while the server states a return', {}],
    ['once it keeps the return back', { crash_return_ppm: null }],
  ] as const)
    it.each(all)(`$name opens, verifies and paid its result, ${when}`, async ({ raw }) => {
      const answer = sent(raw, change);
      expect(() => validateCrashSettlement(answer, answer.round_id)).not.toThrow();
      const round = normaliseCrash(answer);
      expect(round.outcome?.crash_cents).toBe(raw.outcome.crash_cents);
      expect((await check(answer)).fair).toBe(true);
      expect(await crashRoundPaidItsResult(round)).toBe(true);
      // The law, which the browser no longer holds, still gives this very point.
      expect(
        (
          await verifyCrashRoundAgainstTheLaw({
            serverSeed: raw.fairness.server_seed,
            serverSeedHash: raw.fairness.server_seed_hash,
            clientSeed: raw.fairness.client_seed,
            nonce: raw.fairness.nonce,
            roll: raw.fairness.roll,
            crashCents: raw.fairness.crash_cents,
            betChips: raw.bet_chips,
            minimumPayoutChips: raw.minimum_payout_chips ?? 0,
            payoutVersion: raw.payout_version,
            guaranteeChips: round.wheel_minimum_payout_chips ?? 0,
          })
        ).fair
      ).toBe(true);
    });

  it.each(all)('$name is refused when it does not hold together', async ({ raw }) => {
    const seed = sent(raw);
    seed.fairness.server_seed = 'f'.repeat(64);
    expect((await check(seed)).fair).toBe(false);
    const roll = sent(raw);
    roll.fairness.roll = (roll.fairness.roll + 1) % 2 ** 48;
    expect((await check(roll)).rollMatches).toBe(false);
    // The point it reveals is the point it ended on, and never under its own floor.
    const point = sent(raw);
    point.fairness.crash_cents += 1;
    expect(() => validateCrashSettlement(point, point.round_id)).toThrow();
    const under = sent(raw);
    under.fairness.crash_cents = under.outcome.crash_cents = 99;
    expect(() => validateCrashSettlement(under, under.round_id)).toThrow();
    const paid = normaliseCrash(sent(raw));
    paid.outcome!.payout_chips = Math.round(paid.outcome!.payout_chips * 100 + 1) / 100;
    expect(await crashRoundPaidItsResult(paid)).toBe(false);
  });

  it('a contract 7 floor is the one the server states, never under what a lost round pays', () => {
    const terms = { betChips: 1, minimumPayoutChips: 0.5, guaranteeChips: 1.5 };
    expect(statedCrashFloorCents(155, terms)).toBe(155);
    expect(statedCrashFloorCents(150, terms)).toBe(150);
    for (const wrong of [149, 99, 2001, 155.5, NaN, null, undefined, '155'])
      expect(statedCrashFloorCents(wrong, terms), String(wrong)).toBeNull();
    for (const bet of [0, -1, NaN])
      expect(statedCrashFloorCents(155, { ...terms, betChips: bet })).toBeNull();
    expect(() =>
      validateCrashSettlement(sent(played, { crash_floor_cents: 149 }), played.round_id)
    ).toThrow();
    expect(() =>
      validateCrashSettlement(sent(played, { crash_floor_cents: undefined }), played.round_id)
    ).toThrow();
  });
});
