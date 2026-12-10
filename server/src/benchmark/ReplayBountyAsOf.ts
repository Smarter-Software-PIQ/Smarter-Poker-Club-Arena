/**
 * THE BOUNTY FIGURES OF A HISTORICAL NODE, AS OF ITS DECISION (2026-12-10).
 *
 * Until 2026-12-10 a recorded tournament decision node carried the bounty FLAGS
 * (isPko, isBounty, isMysteryBounty) but none of the bounty FIGURES the live
 * decision read (TournamentBrainContext: bountyFactor, the funded pools, the mean
 * head, the mystery inventory, each seat's head). Every replay of a bounty event
 * therefore ran it as a regular event. Nodes recorded from 2026-12-10 carry the
 * figures (HorsePublicTournamentStage `bounty`); this module rebuilds them for the
 * older ones from the database, the way OpponentHudAsOf rebuilds the lifetime HUD
 * (PR #13015): every input strictly before the decision time, nothing after.
 *
 * Inputs (read-only pull, one record per event; nothing here reads a database):
 *  - the tournaments row: flags, bounty_amount (the bought head), guaranteed_prize,
 *    the final prize_pool / bounty_pool, is_rebuy / is_reentry, mystery activation;
 *  - ent: every entry purchase (wallet debits tournament_buyin / rebuy / addon);
 *  - reg: every registration;
 *  - ko : every collection (tournament_bounties: eliminated, collector, share,
 *         added_to_collector_bounty), in settlement order;
 *  - ch : every mystery chest with its award's reservation time.
 *
 * How each figure is rebuilt (the live formula it mirrors in brackets):
 *  - heads [current_bounty, fn_collect_bounty / rebuy]: a registration sets the
 *    bought head; a collection adds added_to_collector_bounty to the collector and
 *    sets the eliminated player's head to 0; a rebuy adds the bought head (a
 *    re-entry sets it); a mystery activation sets every head to 0.
 *    bountyByUser = the heads > 0 [TournamentBrainContext only lists heads > 0];
 *    meanBountyCents = their mean [liveBounties].
 *  - pools [deriveContext]: the final pools scaled by the share of entry purchases
 *    made before the decision (bounty pool by count of entries and rebuys, prize
 *    pool by amount incl. add-ons); the paid prize pool is the larger of that and
 *    the guarantee. bountyFactor = bounty / (prize + bounty) for PKO and bounty
 *    events. DECLARED APPROXIMATION: the scaling assumes every entry funds the
 *    pools alike, as the event's terms do.
 *  - mystery inventory [deriveBountyLandscape]: chests created before the decision,
 *    a chest whose award was reserved before it is claimed, the rest available.
 */
import { deriveBountyLandscape, type ChestRow } from '../services/TournamentBrainContext.js';
import type { ReplayBountyFigures } from '../engine/HorseComplaintReplay.js';

export interface BountyEventRecord {
  id: string;
  is_pko: boolean | null;
  is_bounty: boolean | null;
  is_mystery_bounty: boolean | null;
  is_rebuy?: boolean | null;
  is_reentry?: boolean | null;
  /** the bought head, whole currency units */
  bounty_amount: number | string | null;
  guaranteed_prize?: number | string | null;
  /** final pools, whole currency units */
  prize_pool: number | string | null;
  bounty_pool: number | string | null;
  mystery_activated_ms?: number | null;
  /** [ms, user, category, amount] */
  ent: Array<[number, string, string, number]>;
  /** [ms, user] */
  reg: Array<[number, string]>;
  /** [ms, eliminated, collector, share, added to the collector's head] (units) */
  ko: Array<[number, string, string, number, number]>;
  /** [created ms, amount cents, status now, award reserved ms | null] */
  ch: Array<[number, number, string, number | null]>;
}

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const cents = (units: number): number => Math.round(Math.max(0, units) * 100);

type Step =
  | { ms: number; o: 0; kind: 'reg'; user: string }
  | { ms: number; o: 1; kind: 'buy'; user: string; cat: string }
  | { ms: number; o: 2; kind: 'ko'; elim: string; coll: string; toHead: number }
  | { ms: number; o: 3; kind: 'activate' };

export class ReplayBountyAsOf {
  private readonly events = new Map<string, BountyEventRecord>();
  private readonly steps = new Map<string, Step[]>();

  constructor(events: Record<string, BountyEventRecord> | BountyEventRecord[]) {
    for (const e of Array.isArray(events) ? events : Object.values(events)) {
      if (!e || typeof e.id !== 'string') continue;
      this.events.set(e.id, e);
      const steps: Step[] = [];
      for (const [ms, user] of e.reg ?? [])
        if (user) steps.push({ ms: num(ms), o: 0, kind: 'reg', user });
      for (const [ms, user, cat] of e.ent ?? [])
        if (user && (cat === 'rebuy' || cat === 'tournament_buyin'))
          steps.push({ ms: num(ms), o: 1, kind: 'buy', user, cat });
      for (const [ms, elim, coll, , toHead] of e.ko ?? [])
        steps.push({ ms: num(ms), o: 2, kind: 'ko', elim, coll, toHead: num(toHead) });
      if (e.is_mystery_bounty && num(e.mystery_activated_ms) > 0)
        steps.push({ ms: num(e.mystery_activated_ms), o: 3, kind: 'activate' });
      steps.sort((a, b) => a.ms - b.ms || a.o - b.o);
      this.steps.set(e.id, steps);
    }
  }

  /** True when the event is a bounty event this source holds. */
  has(tournamentId: string | null | undefined): boolean {
    return !!tournamentId && this.events.has(tournamentId);
  }

  /** True when the pulled row names a bounty event (PKO, bounty or mystery). */
  isBountyEvent(tournamentId: string | null | undefined): boolean {
    const e = tournamentId ? this.events.get(tournamentId) : undefined;
    return !!e && (e.is_pko === true || e.is_bounty === true || e.is_mystery_bounty === true);
  }

  /**
   * The figures the decision context held at `asOfMs`, from inputs strictly
   * before it; null when the event is not held here or the time is unknown.
   */
  figuresAt(
    tournamentId: string | null | undefined,
    asOfMs: number | null
  ): ReplayBountyFigures | null {
    if (!tournamentId || asOfMs === null || !Number.isFinite(asOfMs)) return null;
    const e = this.events.get(tournamentId);
    if (!e) return null;
    const base = Math.max(0, num(e.bounty_amount));
    const rebuyAdds = e.is_rebuy === true;
    const heads = new Map<string, number>();
    for (const s of this.steps.get(tournamentId) ?? []) {
      if (s.ms >= asOfMs) break;
      if (s.kind === 'reg') {
        if (!heads.has(s.user)) heads.set(s.user, base);
      } else if (s.kind === 'buy') {
        const had = heads.get(s.user);
        if (had === undefined) heads.set(s.user, base);
        else if (s.cat === 'rebuy') heads.set(s.user, rebuyAdds && had > 0 ? had + base : base);
        else heads.set(s.user, base); // a second buy-in is a re-entry
      } else if (s.kind === 'ko') {
        if (s.coll)
          heads.set(s.coll, Math.round(((heads.get(s.coll) ?? base) + s.toHead) * 100) / 100);
        if (s.elim) heads.set(s.elim, 0);
      } else {
        for (const u of heads.keys()) heads.set(u, 0);
      }
    }
    const bountyByUser: Record<string, number> = {};
    const live: number[] = [];
    for (const [u, h] of heads) {
      const c = cents(h);
      if (c > 0) {
        bountyByUser[u] = c;
        live.push(c);
      }
    }
    // Pools as of the decision.
    let n = 0;
    let nAll = 0;
    let v = 0;
    let vAll = 0;
    for (const [ms, , cat, amount] of e.ent ?? []) {
      const a = Math.max(0, num(amount));
      vAll += a;
      if (cat !== 'addon') nAll++;
      if (num(ms) < asOfMs) {
        v += a;
        if (cat !== 'addon') n++;
      }
    }
    const finalBounty = Math.max(0, num(e.bounty_pool));
    const finalPrize = Math.max(0, num(e.prize_pool));
    const bountyPool = nAll > 0 ? (finalBounty * n) / nAll : finalBounty;
    const prizePool = Math.max(
      vAll > 0 ? (finalPrize * v) / vAll : finalPrize,
      Math.max(0, num(e.guaranteed_prize))
    );
    const bountyFactor =
      (e.is_pko === true || e.is_bounty === true) && prizePool + bountyPool > 0
        ? Math.max(0, Math.min(1, bountyPool / (prizePool + bountyPool)))
        : 0;
    const chests: ChestRow[] = (e.ch ?? [])
      .filter(([ms]) => num(ms) < asOfMs)
      .map(([, amount, status, reserved]) => ({
        amount_cents: num(amount),
        status:
          status === 'void'
            ? 'void'
            : reserved !== null && reserved !== undefined && num(reserved) < asOfMs
              ? 'claimed'
              : 'available',
      }));
    const land = deriveBountyLandscape(chests);
    return {
      bountyFactor,
      prizePoolCents: cents(prizePool),
      bountyPoolCents: cents(bountyPool),
      meanBountyCents: live.length ? Math.round(live.reduce((a, b) => a + b, 0) / live.length) : 0,
      mysteryChestsLeft: land.mysteryChestsLeft,
      mysteryMeanCents: land.mysteryMeanCents,
      mysteryTopCents: land.mysteryTopCents,
      mysteryTopLive: land.mysteryTopLive,
      bountyByUser,
    };
  }
}
