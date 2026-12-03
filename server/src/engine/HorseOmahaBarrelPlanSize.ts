/**
 * omahaBarrelPlanRollIsPriced v2 (PLO-OWNER lead-14 worker BARREL2, 2026-12-03; default OFF with the option, read
 * `=== true`): THE SIZE OF THE PRICED TURN BARREL IS PRICED TOO.
 *
 * WHY. v1 (#12467) made the V7 turn barrel-plan continuation and give-up rolls yield to the V38 EV engine. V38 chose
 * the bet AND its size from its own fold model (equilibrium fold x a pooled multiplier, mostly multiway and mostly
 * Horse answers) with no raise branch on the turn, so a small bet looked cheap: it replaced the rolled size
 * (sizeBase + 0.15 + U(0, 0.1) pot) with sizes under 0.4 pot on 44.1% of the both-bet node-seeds where it changed the
 * size (rolled: 29.4%), the band where people RAISE a Horse's heads-up PLO5 turn bet .294 of the time against .138
 * pooled (lead-14 VAL job 6, l13-val/BARREL-SIZE-BARS.md bar Z3 FAILED). Every grade of v1 recorded the action kind
 * only, so the size it handed to V38 was never graded (docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md).
 *
 * WHAT. On that path only (the barrel-plan roll yielded with this option on, PLO4/PLO5 cash heads-up turn, nothing to
 * call) and only after V38 has chosen to BET (its bet-versus-check pick and its random draw are v1's, unchanged), every
 * legal candidate size of the same V38 grid is priced again on people's measured answers, in V38's own arithmetic
 * (HorseEvEngine.evaluateSpot, three branches):
 *     EV(bet s) = f P + (cont - rho) EV_band(s) + rho max(-s, EV_facing_raise(s))
 *  - f: his fold share in the evidence order his own record -> people's line / pot type / size cell -> equilibrium
 *    (HorseOmahaV38PeopleFold.omahaV38PeopleFoldShare; people's answers only);
 *  - rho: PEOPLE's measured share of heads-up turn first wagers that the answer raises, empirical-Bayes shrunk
 *    line|pot|size -> pot|size -> size -> the pooled raise share of every size, each by k = 27.8 pseudo-answers
 *    (the measured between-player prior of a turn answer);
 *  - the Horse's own hand: its equity against the band that calls and against the strongest share that raises
 *    (HorseEvEngine.continuingEquity, the identity the called branch uses), and its priced answer to the raise: the
 *    better of the call and the fold (HorseOmahaPricedSites.omahaPricedSitesFlopRaiseAnswer; it never re-raises);
 *  - the error of each size, as the line gate measures it: the fold cell's error x dEV/df and the raise cell's error x
 *    dEV/drho, summed per cell (HorseEvEngine lineGate).
 * The size bet is the candidate with the highest EV minus its error (a size that looks best only on a thin cell does
 * not win; ties go to the smaller size), deterministic: no random number is drawn. The bet becomes a check only when
 * even that size's EV plus its error is below the check (the size price makes the bet unprofitable). No size band is
 * banned, there is no floor, no roll, no identity input; public actions and the Horse's own cards only. Pure.
 */
import tables from './HorseOmahaV38PeopleFoldTables.json' with { type: 'json' };
import { continuingEquity, evaluateSpot, type EvAction, type EvSpot } from './HorseEvEngine.js';
import { omahaCbetRaiseRangeShare } from './HorseOmahaCbetRaisePriced.js';
import {
  omahaPricedSitesFlopRaiseAnswer,
  omahaPricedSitesFlopRealization,
} from './HorseOmahaPricedSites.js';
import {
  OMAHA_V38_FOLD_PRIOR_ANSWERS,
  omahaV38FoldSizeCell,
  omahaV38PeopleFoldShare,
  omahaV38PeopleFoldShareErr,
  type OmahaV38FoldLine,
  type OmahaV38FoldRecord,
  type OmahaV38PotType,
} from './HorseOmahaV38PeopleFold.js';

interface PeopleCell {
  n: number;
  fold: number;
  raise: number;
  eq: number;
}
const T = tables as unknown as { cells: Record<string, PeopleCell> };
const SIZES = ['a<40', 'b40-70', 'c70-110', 'd>110'] as const;
const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** People's raise share of a heads-up turn first wager of `ratio` x pot, shrunk to the pooled share; null outside. */
export function omahaBarrelSizeRaiseShare(
  variant: string,
  line: OmahaV38FoldLine,
  pot: OmahaV38PotType,
  ratio: number
): { rho: number; key: string; se: number } | null {
  const g = String(variant ?? '').toLowerCase();
  if ((g !== 'plo4' && g !== 'plo5') || !fin(ratio) || !(ratio > 0)) return null;
  let n0 = 0;
  let r0 = 0;
  for (const z of SIZES) {
    const c = T.cells[`${g}|turn|all|all|${z}`];
    if (c && c.n > 0) {
      n0 += c.n;
      r0 += Math.min(c.raise, c.n);
    }
  }
  if (!(n0 > 0)) return null;
  const k = OMAHA_V38_FOLD_PRIOR_ANSWERS;
  let i = SIZES.indexOf(omahaV38FoldSizeCell(ratio));
  // a size no answer reached reads the next smaller measured size (as the fold share does)
  while (i > 0 && !T.cells[`${g}|turn|all|all|${SIZES[i]}`]) i--;
  const sz = SIZES[i];
  let rho = r0 / n0;
  let key = `${g}|turn|pooled`;
  let n = n0;
  for (const cellKey of [
    `${g}|turn|all|all|${sz}`,
    `${g}|turn|all|${pot}|${sz}`,
    `${g}|turn|${line}|${pot}|${sz}`,
  ]) {
    const c = T.cells[cellKey];
    if (!c || !(c.n > 0)) continue;
    rho = (Math.min(c.raise, c.n) + k * rho) / (c.n + k);
    key = cellKey;
    n = c.n + k;
  }
  if (!fin(rho) || rho < 0 || rho > 1) return null;
  return { rho, key: `rb:${key}`, se: Math.sqrt(Math.max(0, rho * (1 - rho)) / n) };
}

export interface OmahaBarrelSizePeople {
  variant: string;
  line: OmahaV38FoldLine;
  potType: OmahaV38PotType;
  record: OmahaV38FoldRecord;
  equity: number;
  inPosition: boolean;
  rake: number;
}
export interface OmahaBarrelSizeRow {
  amount: number;
  sizeFrac: number;
  ev: number;
  err: number;
  evWithoutRaise: number;
  raiseShare: number | null;
}
export interface OmahaBarrelSizeVerdict {
  /** size: bet `pick`; check: the size price makes every bet worse than the check beyond its error */
  kind: 'size' | 'check';
  pick: OmahaBarrelSizeRow;
  /** the pick the same rule makes with the raise branch left out (report only) */
  pickWithoutRaise: OmahaBarrelSizeRow;
  evCheck: number;
  rows: OmahaBarrelSizeRow[];
}

const norm = (e: Record<string, number> | undefined): number => {
  let s2 = 0;
  for (const k in e ?? {}) if (fin(e![k])) s2 += e![k] * e![k];
  return Math.sqrt(s2);
};

/**
 * The priced size of the barrel V38 chose to bet. `spot` is the V38 spot v1 priced (its normalizeWager must be set, so
 * a priced amount is the amount sent). Null when the spot cannot be priced (the caller keeps v1's bet).
 */
export function omahaBarrelPlanSizePrice(
  spot: EvSpot,
  people: OmahaBarrelSizePeople
): OmahaBarrelSizeVerdict | null {
  try {
    if (spot.toCall > 0 || spot.opponents !== 1 || spot.street !== 'turn') return null;
    if (!spot.normalizeWager) return null;
    const P = spot.pot;
    const effective = Math.min(
      spot.stack,
      spot.effectiveStack > 0 ? spot.effectiveStack : spot.stack
    );
    if (!fin(P) || !(P > 0) || !fin(effective) || !(effective > 0) || !fin(people.equity))
      return null;
    const rk = fin(people.rake) ? Math.max(0, Math.min(0.5, people.rake)) : 0;
    const eq = Math.max(0, Math.min(1, people.equity));
    const { variant, line, potType, record } = people;
    const priced: EvSpot = {
      ...spot,
      indifference: undefined,
      // never read: the gate below makes the pick deterministic (HorseEvEngine returns before the mixing draw)
      rand: () => 0.5,
      foldShareOf: (_i, potFacing, wager) =>
        omahaV38PeopleFoldShare(variant, 'turn', line, potType, record, potFacing, wager),
      raiseBranch: (w) => {
        if (!fin(w) || !(w > 0)) return null;
        const b = Math.min(w, effective);
        const r = omahaBarrelSizeRaiseShare(variant, line, potType, b / P);
        if (r === null) return null;
        const equityRaise = continuingEquity(eq, 1 - omahaCbetRaiseRangeShare(r.rho));
        if (!fin(equityRaise)) return null;
        if (b >= effective - 0.005) return { share: 0, equityRaise, evFacingRaise: -b };
        const real = omahaPricedSitesFlopRealization(people.inPosition, P, b, effective);
        const answer = omahaPricedSitesFlopRaiseAnswer(P, b, effective, equityRaise, real, rk);
        return { share: r.rho, equityRaise, evFacingRaise: answer.ev };
      },
      lineGate: {
        foldErr: (potFacing, wager, f) =>
          omahaV38PeopleFoldShareErr(variant, 'turn', line, potType, record, potFacing, wager, f),
        betContErr: spot.lineGate?.betContErr ?? (() => ({})),
        checkContErr: spot.lineGate?.checkContErr ?? (() => ({})),
        raiseErr: (potFacing, wager) => {
          const r = omahaBarrelSizeRaiseShare(variant, line, potType, wager / potFacing);
          return r && r.se > 0 ? { [r.key]: r.se } : {};
        },
      },
    };
    const v = evaluateSpot(priced);
    const chk = v.candidates.find((a) => a.kind === 'check');
    if (!chk) return null;
    const rows: OmahaBarrelSizeRow[] = v.candidates
      .filter((a): a is Extract<EvAction, { kind: 'bet' | 'raise' }> => a.kind === 'bet')
      .map((a) => ({
        amount: a.amount,
        sizeFrac: a.sizeFrac,
        ev: a.ev,
        err: norm(a.gateErr),
        evWithoutRaise: fin(a.evWithoutRaise) ? a.evWithoutRaise : a.ev,
        raiseShare: fin(a.raiseShare) ? a.raiseShare : null,
      }))
      .sort((x, y) => x.amount - y.amount);
    if (!rows.length) return null;
    const best = (score: (r: OmahaBarrelSizeRow) => number): OmahaBarrelSizeRow => {
      let pick = rows[0];
      for (const r of rows) if (score(r) > score(pick) + 1e-9) pick = r;
      return pick;
    };
    const pick = best((r) => r.ev - r.err);
    const pickWithoutRaise = best((r) => r.evWithoutRaise - r.err);
    // the check line's own later-street error (L on only) enters the bet-vs-check difference as in the line gate
    let checkErr = 0;
    const ce = spot.lineGate?.checkContErr?.(P, effective);
    if (ce) checkErr = norm(ce) * (1 - eq);
    const errDiff = Math.sqrt(pick.err * pick.err + checkErr * checkErr);
    const kind = pick.ev + errDiff < chk.ev ? 'check' : 'size';
    return { kind, pick, pickWithoutRaise, evCheck: chk.ev, rows };
  } catch {
    return null;
  }
}
