/**
 * Option guard v2 (read-only, pure): every kind of change an option makes, valued from the changed decision onward.
 *
 * v1 (horse-option-guard-lib.mjs) could value only a change whose OFF action is a fold, and only when the hand's
 * receipt pointed at one decision: 13 of the 22 options switched ON in the 14 days to Dec 10 came back NOT JUDGED.
 * v2 changes two things:
 *  1. LOCATING. A receipt recorded by an engine with decision pointers (public.ca_horse_hand_receipt_decisions: street,
 *     seat, action ordinal, OFF action kind) names its decision exactly. An older receipt is located as v1 did, but
 *     also by the legality of its OFF action (a check or bet was not facing a bet; a fold, call or raise was), which
 *     resolves most river bluffs and preflop changes; what is still ambiguous stays unvalued and is counted.
 *  2. VALUING. ON is the line the live hand played: the Horse's chips from the decision on (luck-adjusted with
 *     ca_hand_facts.ev_net_bb when the hand had an all-in). OFF is the line the option replaced, estimated by
 *     horse-option-guard-price-lib.mjs: 0 for a fold; for a call, check, bet or raise the equity of the Horse's own
 *     cards on the actual board against the opponent's own called-and-shown hands of the same street, line and size
 *     cell (each-player-once prior when he has too few), with his measured fold and bet frequencies. The value of the
 *     changed decision is ON minus OFF. A change whose OFF line cannot be priced (a draw decided in place, an unknown
 *     OFF size, a multiway spot, no shown range) is NOT JUDGEABLE and its reason is counted.
 * Verdict (lane lead-18 rule, unchanged): ROLLBACK-CANDIDATE at 2 SE below zero over >= 30 valued changed decisions,
 * all people or without the top person; WATCH at 1 SE over >= 30 or 2 SE on fewer; OK otherwise; NOT JUDGEABLE (n)
 * when nothing could be valued. People and Horses as opponents are reported apart; the verdict is on people.
 * The guard only reports. It never changes a switch or a decision. docs/ops/horse-option-guard-v2.md
 */
import {
  BOARD_SIZE,
  STREETS,
  buildCells,
  buildFrequencies,
  cardsOf,
  equityTable,
  lineValue,
  newCellStore,
  rng,
  sizeBucket,
  walkHand,
} from './horse-option-guard-price-lib.mjs';
import {
  CALIBRATION_VERSION,
  DIFFERENCE_HIDES_MAX_POT,
  OUTCOMES,
  differenceHides,
  judgeCalibration,
} from './horse-calibration-lib.mjs';
import { FLAG_SE, MIN_N, WATCH_SE, parseReceipt, streetHint } from './horse-option-guard-lib.mjs';

export const VERDICTS_V2 = Object.freeze(['NOT JUDGEABLE', 'OK', 'WATCH', 'ROLLBACK-CANDIDATE']);
export const POINTER_TABLE = 'ca_horse_hand_receipt_decisions';

/** mean, SE (decision spread plus the estimates' own variance), n. xs: [{ v, var }] in bb. */
export function meanSeV(xs) {
  const n = xs.length;
  if (!n) return { n: 0, mean: null, se: null };
  const mean = xs.reduce((s, x) => s + x.v, 0) / n;
  if (n < 2) return { n, mean, se: null };
  const s2 = xs.reduce((s, x) => s + (x.v - mean) ** 2, 0) / (n - 1);
  const ev = xs.reduce((s, x) => s + (x.var ?? 0), 0);
  return { n, mean, se: Math.sqrt(s2 / n + ev / (n * n)) };
}

export function verdictV2(s, { min = MIN_N } = {}) {
  if (!s || !s.n || s.mean === null || s.mean === undefined) return 'NOT JUDGEABLE';
  const se = s.se ?? Infinity;
  if (s.n >= min && s.mean + FLAG_SE * se < 0) return 'ROLLBACK-CANDIDATE';
  if (s.n >= min && s.mean + WATCH_SE * se < 0) return 'WATCH';
  if (s.n < min && s.mean + FLAG_SE * se < 0) return 'WATCH';
  return 'OK';
}
export const worse = (...vs) =>
  vs.sort((a, b) => VERDICTS_V2.indexOf(b) - VERDICTS_V2.indexOf(a))[0];

const FACING = new Set(['fold', 'call', 'raise']);
const UNFACED = new Set(['check', 'bet']);
const norm = (a) => (a === 'allin' ? 'all_in' : a);
const kindOfLive = (e) =>
  e.act === 'all_in' ? 'all_in' : e.kind === 'call' && e.act !== 'call' ? 'call' : e.act;

/**
 * Locate the changed decisions of one receipt hand.
 * hand: { id, bb, receipt, decisions, players [{s,u,h}], acts, pointers? [{ receipt, ord, street, seat, off }] }
 * -> [{ j (index in walked) | null, how: pointer | unique | ambiguous | missing, from, to }]
 */
export function locateDecisions(hand, walked = walkHand(hand.acts)) {
  const rc = parseReceipt(hand.receipt);
  if (!rc) return [];
  const want = Math.max(1, Number(hand.decisions) || 1);
  const horse = new Map((hand.players ?? []).map((p) => [p.s, p]));
  const ptrs = (hand.pointers ?? []).filter((p) => p.receipt === hand.receipt);
  if (ptrs.length) {
    return ptrs.slice(0, want).map((p) => {
      const j = walked.findIndex((e) => e.i === Number(p.ord));
      const ok = j >= 0 && walked[j].seat === Number(p.seat) && horse.get(walked[j].seat)?.h;
      // offTo: the OFF wager's street total in chips, known only when a replay decided the OFF arm
      const offTo = Number.isFinite(Number(p.offTo)) && p.offTo !== null ? Number(p.offTo) : null;
      return { j: ok ? j : null, how: ok ? 'pointer' : 'missing', from: rc.from, to: rc.to, offTo };
    });
  }
  const hint = streetHint(rc.option);
  let c = walked
    .map((e, j) => ({ e, j }))
    .filter(
      ({ e }) =>
        horse.get(e.seat)?.h &&
        e.origin === 'horse_policy' &&
        (norm(e.act) === rc.to || (rc.to === 'all_in' && e.act === 'all_in'))
    );
  if (hint) c = c.filter(({ e }) => hint.includes(e.street));
  // the OFF action must have been legal at the decision: check/bet only when not facing a bet; fold/call/raise only facing one
  if (UNFACED.has(rc.from)) c = c.filter(({ e }) => e.toCall <= 1e-9);
  else if (FACING.has(rc.from)) c = c.filter(({ e }) => e.toCall > 1e-9);
  if (rc.to === 'bet' || rc.to === 'check') c = c.filter(({ e }) => e.toCall <= 1e-9);
  if (rc.to === 'call' || rc.to === 'fold') c = c.filter(({ e }) => e.toCall > 1e-9);
  const out = [];
  for (let i = 0; i < want; i++) {
    const hit = c.length === want ? c[i] : null;
    out.push({
      j: hit ? hit.j : null,
      how: c.length === want ? 'unique' : c.length > want ? 'ambiguous' : 'missing',
      from: rc.from,
      to: rc.to,
    });
  }
  return out;
}

/** The opponent that matters at walked[j]: the bettor faced, or the single live opponent; multiway is named. */
export function opponentAt(hand, walked, j) {
  const e = walked[j];
  const bySeat = new Map((hand.players ?? []).map((p) => [p.s, p]));
  const folded = new Set(walked.slice(0, j).filter((d) => d.act === 'fold').map((d) => d.seat));
  const live = new Set((hand.players ?? []).map((p) => p.s).filter((s) => !folded.has(s)));
  live.delete(e.seat);
  const agg = walked
    .slice(0, j)
    .reverse()
    .find((d) => d.street === e.street && d.aggressive);
  const others = [...live];
  const personLive = others.some((s) => bySeat.get(s) && !bySeat.get(s).h);
  const bettor = e.toCall > 1e-9 && agg ? bySeat.get(agg.seat) : null;
  const single = others.length === 1 ? bySeat.get(others[0]) : null;
  const key = bettor ?? single;
  // the check closes the street when every other live seat has already acted on it
  const actedOnStreet = new Set(walked.slice(0, j).filter((d) => d.street === e.street && !d.forced).map((d) => d.seat));
  return {
    multiway: others.length > 1,
    opp: key ? { u: key.u, isHorse: !!key.h } : null,
    group: key ? (key.h ? 'horse' : 'person') : personLive ? 'person' : 'horse',
    personKey: key && !key.h ? key.u : null,
    bet: agg ? { line: agg.kind, bucket: agg.bucket } : null,
    closes: others.length > 0 && others.every((s) => actedOnStreet.has(s)),
  };
}

/** Assumed OFF size when the OFF line is a bet or raise whose size the receipt does not carry (labelled). */
export function assumedOffAdd(gv, P, C) {
  const plo = /^plo/.test(String(gv));
  return plo ? C + (P + C) : C > 0 ? 3 * C : 0.66 * P;
}

/**
 * Value every changed decision of one receipt hand. ctx: { store (shown cells), freq (frequencies) }.
 * -> [{ option, change, street, how, group, personKey, value|null (bb), var, model, source, why }]
 */
export function valueHand(hand, ctx) {
  const rc = parseReceipt(hand.receipt);
  if (!rc) return [];
  const bb = Number(hand.bb);
  const walked = walkHand(hand.acts);
  const facts = new Map((hand.facts ?? []).map((f) => [f.u, f]));
  const bySeat = new Map((hand.players ?? []).map((p) => [p.s, p]));
  const board = cardsOf(hand.cc ?? []);
  const out = [];
  for (const loc of locateDecisions(hand, walked)) {
    const base = { option: rc.option, change: `${rc.from}>${rc.to}`, from: rc.from, to: rc.to, how: loc.how };
    if (loc.j === null) {
      out.push({ ...base, street: null, group: 'unknown', value: null, why: loc.how === 'ambiguous' ? 'ambiguous: the receipt names no decision' : 'decision not found in the hand' });
      continue;
    }
    const e = walked[loc.j];
    const ow = opponentAt(hand, walked, loc.j);
    const row = { ...base, street: e.street, group: ow.group, personKey: ow.personKey, multiway: ow.multiway };
    const me = bySeat.get(e.seat);
    const f = facts.get(me?.u);
    if (!f || !(bb > 0)) {
      out.push({ ...row, value: null, why: 'no ca_hand_facts row' });
      continue;
    }
    const realised = (Number(f.ret) - Number(f.inv) + e.invBefore) / bb;
    const onV = f.ev === null || f.ev === undefined ? realised : Number(f.ev) + e.invBefore / bb;
    if (rc.from === 'none') {
      out.push({ ...row, value: null, onSide: onV, why: 'OFF is a draw decided in place (no OFF action)' });
      continue;
    }
    const offSizeKnown = loc.offTo !== null && loc.offTo !== undefined;
    if (rc.from === rc.to && rc.from !== 'none' && !offSizeKnown) {
      out.push({ ...row, value: null, onSide: onV, why: `size change: OFF ${rc.from} size unknown` });
      continue;
    }
    if (rc.from === 'fold') {
      out.push({ ...row, value: onV, var: 0, model: 'OFF folds: 0 from here', source: 'realised' });
      continue;
    }
    if (ow.multiway && rc.from !== 'fold') {
      out.push({ ...row, value: null, onSide: onV, why: 'multiway: OFF line not priced' });
      continue;
    }
    const hc = cardsOf(hand.horseCards?.[me.u] ?? []);
    const nb = BOARD_SIZE[e.street];
    let table = null;
    if (hc.length >= 2 && board.length >= nb && STREETS.includes(e.street))
      table = cachedTable(hc, board.slice(0, nb), `${hand.id}|${e.i}`);
    const P = e.potBefore;
    const C = e.toCall;
    const offWagers = ['bet', 'raise', 'all_in'].includes(rc.from);
    // what the Horse had already put in on this street is the street's top bet less what it still owes
    const A = !offWagers ? null : offSizeKnown ? Math.max(0, loc.offTo - (e.top - e.toCall)) : assumedOffAdd(hand.gv, P, C);
    const priced = {
      gv: hand.gv,
      P,
      C,
      street: e.street,
      opp: ow.opp,
      closes: ow.closes,
      eqTable: table,
      betLine: ow.bet?.line ?? 'bet',
      betBucket: ow.bet?.bucket ?? null,
      store: sourceFor(ctx, hand.id, hand.at).store,
      freq: sourceFor(ctx, hand.id, hand.at).freq,
      handId: hand.id,
    };
    const spot = { gv: hand.gv, ...spotOf(walked, loc.j, board), band: strengthBand(tableStrength(table) ?? 0) };
    // SYMMETRIC: both arms are valued by the same estimator (the live arm is no longer its realised result against an
    // estimated OFF arm: verify19, Dec 11, found the estimate of aggressive lines biased up, so realised-vs-estimated
    // read every raise the option removed as a loss)
    const lv = lineValue({ ...priced, line: rc.from, A });
    if (lv.value === null) {
      out.push({ ...row, value: null, onSide: onV, why: lv.why });
      continue;
    }
    const onLine = rc.to === 'allin' ? 'all_in' : rc.to;
    const lvOn = lineValue({ ...priced, line: onLine, A: ['bet', 'raise', 'all_in'].includes(onLine) ? e.added : null });
    if (lvOn.value === null) {
      out.push({ ...row, value: null, onSide: onV, why: `ON line not priced: ${lvOn.why}` });
      continue;
    }
    // the measured play after the line, for both estimated arms (a fold is 0 from here: nothing follows it)
    if (ctx.continuation) {
      const strength = tableStrength(table);
      const potBb = (P + C) / bb;
      let missing = null;
      for (const [arm, line] of [[lv, rc.from], [lvOn, onLine]]) {
        if (line === 'fold') continue;
        const c = continuationFor(ctx.continuation, { id: hand.id, at: hand.at, gv: hand.gv, street: e.street, line, strength, potBb });
        if (!c) {
          missing = line;
          break;
        }
        arm.value += c.bb * bb;
        arm.var = (arm.var ?? 0) + c.varBb * bb * bb;
        arm.model = `${arm.model}; then the measured play after the line (${c.key}, n ${c.n})`;
      }
      if (missing) {
        out.push({ ...row, value: null, onSide: onV, why: `no measured play after ${lineTypeOf(missing, e.street)} in this state (fewer than ${CONTINUATION_MIN_N} known decisions)` });
        continue;
      }
    }
    // the calibration gate: a line is used only where its own cell (game, street, line, the Horse's strength) is calibrated.
    // "Cannot be told" is not a pass, and no calibration at all is "cannot be told"
    const sizeOnly = rc.from === onLine && ['bet', 'raise', 'all_in'].includes(onLine) && e.street !== 'preflop';
    const cellKeys = [rc.from, onLine].map((l, i) => {
      if (l === 'fold') return null;
      if (!sizeOnly) return calibrationKey(hand.gv, e.street, l, spot.band);
      // a change of size only: each size on its own, where Horses really bet or raised that size on that street
      return calibrationKey(hand.gv, e.street, l, `size ${sizeBucket(((i ? e.added : A) - C) / Math.max(P + C, 1e-9))}`);
    });
    const judged = cellKeys.map((k) => (k === null ? null : (ctx.calibration?.get(k) ?? { outcome: 'cannot be told', why: 'no known decisions' })));
    const bad = judged.findIndex((c) => c && c.outcome !== 'calibrated');
    if (bad >= 0) {
      const c = judged[bad];
      out.push({ ...row, value: null, onSide: onV, uncalibrated: c.outcome, why: `${c.outcome}: ${cellKeys[bad].replace(/\|/g, ' ')}: ${c.why}` });
      continue;
    }
    const [cOff, cOn] = judged;
    const hidesPot = differenceHides(cOff ?? cOn, cOff && cOn ? cOn : null);
    if (hidesPot > DIFFERENCE_HIDES_MAX_POT) {
      out.push({ ...row, value: null, onSide: onV, uncalibrated: 'cannot be told', why: `cannot be told: ON minus OFF can hide ${hidesPot.toFixed(2)} pot (limit ${DIFFERENCE_HIDES_MAX_POT})` });
      continue;
    }
    out.push({
      ...row,
      value: (lvOn.value - lv.value) / bb,
      var: ((lv.var ?? 0) + (lvOn.var ?? 0)) / (bb * bb),
      hides: (hidesPot * (P + C)) / bb,
      onSide: lvOn.value / bb,
      onRealised: onV,
      spot,
      offLine: rc.from,
      onLine,
      offSide: lv.value / bb,
      model: `ON ${lvOn.model} minus OFF ${lv.model}${A === null ? '' : offSizeKnown ? ' (OFF size: the replayed OFF decision)' : " (OFF size assumed: pot raise in Omaha, 3x or 2/3 pot in Hold'em)"}`,
      offSize: A === null ? null : offSizeKnown ? 'replayed' : 'assumed',
      source: `ON ${lvOn.source}; OFF ${lv.source}`,
    });
  }
  return out;
}

/** People in a hand (non-Horse seats with an id). */
export const peopleIn = (hand) =>
  (hand.players ?? []).filter((p) => !p.h && p.u).map((p) => p.u);

/**
 * Judge one option from its valued decisions. decs: valueHand rows (+ hand people via withTop).
 * -> { changed, valued, kinds, people: {all, withoutTop, top}, horses, verdict, notJudgeable, reasons, nearZ }
 */
export function judgeOption(option, hands, decs, hashKey, { fullSe = null } = {}) {
  const count = new Map();
  for (const h of hands) for (const u of new Set(peopleIn(h))) count.set(u, (count.get(u) ?? 0) + 1);
  const [top, topHands] = [...count.entries()].sort((a, b) => b[1] - a[1])[0] ?? [null, 0];
  const pv = (sel) => meanSeV(sel.filter((d) => d.value !== null).map((d) => ({ v: d.value, var: d.var ?? 0 })));
  const people = decs.filter((d) => d.group === 'person');
  const horses = decs.filter((d) => d.group === 'horse');
  // the full SE (bootstrap of the whole valuation) replaces the decisions-only SE when it was computed
  // never narrower than the decisions-only SE: a bootstrap that spreads less than the decisions do (two arms of the
  // same line moving together) does not make an option more certain than its own decisions say
  const withSe = (st, se) =>
    se === null || se === undefined || !st.n ? st : { ...st, seDecisions: st.se, seBootstrap: se, se: Math.max(se, st.se ?? 0) };
  const all = withSe(pv(people), fullSe?.all);
  const withoutTop = withSe(pv(people.filter((d) => !d.withTop)), fullSe?.withoutTop);
  const topOnly = pv(people.filter((d) => d.withTop));
  const hs = pv(horses);
  // the ON arm as estimated beside the ON arm as it really went (live hands that played ON), people only
  const both = people.filter((d) => d.value !== null && Number.isFinite(d.onSide) && Number.isFinite(d.onRealised) && d.liveArm !== 'off');
  const onCompare = {
    estimated: meanSeV(both.map((d) => ({ v: d.onSide, var: 0 }))),
    realised: meanSeV(both.map((d) => ({ v: d.onRealised, var: 0 }))),
  };
  const kinds = {};
  for (const d of decs) kinds[d.change] = (kinds[d.change] ?? 0) + 1;
  const reasons = {};
  for (const d of decs)
    if (d.value === null) reasons[d.why ?? 'unvalued'] = (reasons[d.why ?? 'unvalued'] ?? 0) + 1;
  const valued = decs.filter((d) => d.value !== null).length;
  const located = {};
  for (const d of decs) located[d.how] = (located[d.how] ?? 0) + 1;
  // ROLLBACK-CANDIDATE needs ALL people 2 SE below zero over >= 30 (lead-19, Dec 11): the arm without the top person
  // alone can raise an option to WATCH, never higher
  let vWo = verdictV2(withoutTop);
  if (vWo === 'ROLLBACK-CANDIDATE') vWo = 'WATCH';
  let verdict = worse(verdictV2(all), vWo);
  if (all.n === 0 && withoutTop.n === 0) verdict = 'NOT JUDGEABLE';
  // the calibration gate at the option: when most of its changed decisions need a line the estimator does not
  // reproduce, what is left is not the option, so it is NOT JUDGEABLE; when any do, it is never a rollback candidate
  const uncalibrated = decs.filter((d) => d.value === null && d.uncalibrated).length;
  const biased = decs.filter((d) => d.value === null && d.uncalibrated === 'biased').length;
  let njWhy = null;
  if (uncalibrated * 2 > decs.length) {
    verdict = 'NOT JUDGEABLE';
    njWhy = `the estimate of ${uncalibrated} of its ${decs.length} changed decisions is not calibrated (${biased} biased, ${uncalibrated - biased} cannot be told)`;
  } else if (uncalibrated && verdict === 'ROLLBACK-CANDIDATE') verdict = 'WATCH';
  // an effect smaller than what the estimates behind it can hide is neither a loss nor a pass: it cannot be told
  const pvd = people.filter((d) => d.value !== null);
  const hides = pvd.length ? pvd.reduce((s, d) => s + (d.hides ?? 0), 0) / pvd.length : 0;
  if (verdict !== 'NOT JUDGEABLE' && hides > 0 && Math.abs(all.mean) <= hides) {
    njWhy = `cannot be told: ${msV(all)} is within the ${hides.toFixed(1)} bb its estimates can hide`;
    verdict = 'NOT JUDGEABLE';
  }
  const z = (s) => (s && s.n >= 2 && s.se ? s.mean / s.se : null);
  const zs = [z(all), z(withoutTop)].filter((x) => x !== null);
  // a rollback candidate either has the arm without the top person agreeing in sign over >= 10, or says plainly that
  // it rests on one person
  const agrees = withoutTop.n >= 10 && withoutTop.mean !== null && Math.sign(withoutTop.mean) === Math.sign(all.mean);
  const restsOnOnePerson = verdict === 'ROLLBACK-CANDIDATE' && !agrees;
  const seWord = fullSe ? `full SE: the larger of the decisions' SE and ${fullSe.draws} bootstrap draws (hands, response rates, shown ranges and the measured play after the line refitted in each)` : 'SE from the decisions only (no bootstrap was run)';
  const note =
    verdict === 'ROLLBACK-CANDIDATE'
      ? `${restsOnOnePerson ? `RESTS ON ONE PERSON (without the top person ${msV(withoutTop)})` : `without the top person agrees: ${msV(withoutTop)}`}; ${seWord}`
      : null;
  return {
    option,
    hands: hands.length,
    changed: decs.length,
    valued,
    kinds,
    located,
    people: { all, withoutTop, top: { key: top ? hashKey(top) : null, share: hands.length ? topHands / hands.length : 0, ...topOnly } },
    horses: { ...hs, verdict: verdictV2(hs) },
    verdict,
    restsOnOnePerson,
    note,
    onCompare,
    fullSeDraws: fullSe?.draws ?? 0,
    uncalibrated,
    biased,
    hides,
    ...(njWhy ? { njWhy } : {}),
    notJudgeable: verdict === 'NOT JUDGEABLE' ? decs.length : 0,
    reasons,
    nearZ: zs.length ? Math.min(...zs) : null,
  };
}

/** A replay decision whose live hand took the OFF arm: valued live minus the ON estimate, so ON minus OFF is its negative. */
export function flipped(d) {
  return {
    ...d,
    change: `${d.to}>${d.from}`,
    from: d.to,
    to: d.from,
    value: d.value === null ? null : -d.value,
    onSide: d.offSide,
    offSide: d.onSide,
    liveArm: 'off',
  };
}

/** Group receipt hands per option, value and judge each. options: [{ option, on_at }]. */
export function guardReportV2(hands, options, ctx, hashKey) {
  const byOpt = new Map(options.map((o) => [o.option, { ...o, hands: [] }]));
  for (const h of hands) {
    const rc = parseReceipt(h.receipt);
    if (rc && byOpt.has(rc.option)) byOpt.get(rc.option).hands.push(h);
  }
  const rows = [];
  for (const o of byOpt.values()) {
    const count = new Map();
    for (const h of o.hands) for (const u of new Set(peopleIn(h))) count.set(u, (count.get(u) ?? 0) + 1);
    const top = [...count.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
    const valued = (h) => {
      // the same receipt hand is valued once per run (the weekly report reads it for several periods)
      if (!ctx.memo) return valueHand(h, ctx);
      // a record hand and a replay hand can carry the same hand id and the same receipt text: the replay's names its
      // decision and its OFF size, so the two are never one memo entry
      const k = `${h.id}|${h.receipt}|${h.sign ?? 1}|${(h.pointers ?? []).map((p) => `${p.ord}:${p.offTo ?? ''}`).join(',')}`;
      if (!ctx.memo.has(k)) ctx.memo.set(k, valueHand(h, ctx));
      return ctx.memo.get(k);
    };
    const decs = o.hands.flatMap((h) =>
      valued(h).map((d) => ({
        ...(h.sign === -1 ? flipped(d) : d),
        withTop: top !== null && peopleIn(h).includes(top),
        at: h.at,
      }))
    );
    let row = judgeOption(o.option, o.hands, decs, hashKey);
    // the full SE is bootstrapped for an option the decisions-only SE makes a rollback candidate (the full SE is the
    // larger one, so no other option can become one)
    // a candidate must be calibrated in its own spots (and against the dominant person when he holds >= 50%)
    // (one whose values are all realised results rests on no estimate, so there is nothing to calibrate)
    if (row.verdict === 'ROLLBACK-CANDIDATE' && decs.some((d) => d.value !== null && d.spot)) {
      const sc = spotCalibration(decs, ctx, { topU: top, topShare: row.people.top.share });
      row = { ...row, spotCalibration: sc };
      if (!sc.ok) {
        const njWhy = `spot not calibrated (it was a rollback candidate on its cells: ${msV(row.people.all)}): ${sc.words}`;
        row = { ...row, verdict: 'NOT JUDGEABLE', njWhy, note: njWhy };
      }
    }
    // the full SE (skipped when the replay plainly does not match live: the caller's live check makes it not judgeable)
    const offLive = o.hands.filter((h) => h.sign === -1).length;
    if (row.verdict === 'ROLLBACK-CANDIDATE' && ctx.boot && offLive <= LIVE_MISMATCH_MAX * o.hands.length) {
      const sc = row.spotCalibration;
      row = { ...judgeOption(o.option, o.hands, decs, hashKey, { fullSe: bootstrapOption(o.hands, top, ctx) }), spotCalibration: sc };
      if (sc && row.verdict === 'ROLLBACK-CANDIDATE') row = { ...row, note: `${row.note}; spot calibration: ${sc.words}` };
    }
    rows.push({ ...row, onSince: o.on_at, decisions: decs });
  }
  return rows.sort(
    (a, b) =>
      VERDICTS_V2.indexOf(b.verdict) - VERDICTS_V2.indexOf(a.verdict) ||
      (a.nearZ ?? 99) - (b.nearZ ?? 99) ||
      b.changed - a.changed
  );
}

/**
 * One option judged from both layers. rec: its guardReportV2 row from the per-hand records (or null); rp: the replay
 * path's entry (readReplayRoot) with `row` = guardReportV2 of its hands (or null when it was not replayed).
 * -> { verdict, basis: 'records' | 'replay' | 'records + replay' | 'none', why (when NOT JUDGEABLE, plain words) }
 * The verdict is the worse of the layers that could value something; the layers read the same hands, so they are two
 * readings, never two samples to add.
 */
export function combineLayers(rec, rp) {
  const judged = (r) => !!r && r.verdict !== 'NOT JUDGEABLE';
  const rr = rp?.row ?? null;
  const basis = judged(rec) && judged(rr) ? 'records + replay' : judged(rec) ? 'records' : judged(rr) ? 'replay' : 'none';
  if (basis !== 'none')
    return { verdict: worse(judged(rec) ? rec.verdict : 'OK', judged(rr) ? rr.verdict : 'OK'), basis, why: null };
  const top = (reasons) =>
    Object.entries(reasons ?? {})
      .sort((a, b) => b[1] - a[1])
      .slice(0, 2)
      .map(([w, n]) => `${w} ${n}`)
      .join('; ');
  const parts = [];
  if (rec?.njWhy) parts.push(`records: ${rec.njWhy}`);
  else if (!rec || !rec.changed) parts.push('records: none in the window');
  else if (!rec.people.all.n && rec.valued) parts.push(`records: ${rec.changed} changed, all against Horses`);
  else parts.push(`records: ${rec.changed} changed, none valued (${top(rec.reasons)})`);
  const st = rp?.status ?? null;
  if (rr?.njWhy) parts.push(`replay: ${rr.njWhy}`);
  else if (!rp || !st) parts.push('replay: not run for this option');
  else if (!st.replayed && rec?.changed && /fired on no decision/.test(st.why ?? ''))
    // the records show changes the replay did not reproduce: say so, never "changed nothing"
    parts.push(
      `replay: its acted receipt fired on no decision under today's switches and code, though the records show ${rec.changed} changed (the replay does not rebuild that day's engine state or switch state)`
    );
  else if (!st.replayed) parts.push(`replay: ${st.why}`);
  else if (!rp.changed) parts.push(`replay: acted on ${st.actedNodes} decisions, changed none of the ${rp.nodes} in the window`);
  else if (!rr || !rr.changed) parts.push(`replay: ${rp.changed} changed, the live hand took neither arm in ${rp.neither}`);
  else if (!rr.people.all.n && rr.valued) parts.push(`replay: ${rr.changed} changed, all against Horses`);
  else parts.push(`replay: ${rr.changed} changed, none valued (${top(rr.reasons)})`);
  return { verdict: 'NOT JUDGEABLE', basis, why: parts.join(' / ') };
}

/** The calibration line type of a line on a street: preflop is kept apart from the streets after the flop. */
export const lineTypeOf = (line, street) => `${line === 'allin' ? 'all_in' : line}${street === 'preflop' ? ' preflop' : ''}`;
/** The cell a line is calibrated in: game, street, line and the Horse's strength band (or `size <bucket>`). */
export const calibrationKey = (gv, street, line, cls) => `${gv}|${street}|${line === 'allin' ? 'all_in' : line}|${cls}`;

/**
 * THE PLAY AFTER THE LINE, MEASURED (lead-19 order, Dec 11 5:20 PM). lineValue prices a line as if nothing were bet
 * after it. What really follows (his bets, checks and raises on the streets to come, and the Horse's own policy
 * answering them) is measured on known ground: every Horse decision against one person that really took a line, in
 * the replay's base hands. The continuation term of a state is the mean of (realised - no-further-betting estimate)
 * per pot big blind (a ratio of sums), in cells of game family (Hold'em / Omaha), street, line and the Horse's strength on that board (its
 * equity against a random holding, four bands).
 * FORWARD (sweepD, 2026-12-25): a decision is valued with what was measured on EARLIER UTC days only. Until then the
 * hands were split in two halves, each valued with the other, and the two were pooled: predicted minus realised is then
 * zero by arithmetic whatever the estimate was, so the calibration could not fail
 * (docs/horse-root-causes.d/the-guards-calibration-could-not-fail.md). A state with fewer than 30 earlier known decisions in
 * its cell (and in its coarser cell without the strength band) has no measured continuation and is not valued: the guard
 * never extrapolates the play after a line into states the Horse never reached with it.
 */
export const CONTINUATION_MIN_N = 30;
export const strengthBand = (s) => (s < 0.35 ? 's<35' : s < 0.5 ? 's35-50' : s < 0.65 ? 's50-65' : 's>=65');
export const tableStrength = (table) => (table && table.length ? table.reduce((a, [, e]) => a + e, 0) / table.length : null);
const contKeys = (gv, street, line, strength) => {
  const fam = /^plo/.test(String(gv)) ? 'plo' : 'nlh';
  const base = `${fam}|${street}|${line === 'allin' ? 'all_in' : line}`;
  return [`${base}|${strengthBand(strength)}`, base];
};
const DAY_MS = 86_400_000;
/** The UTC day of an instant (a whole number), or null when the time is not known. */
export const dayOf = (at) => {
  const t = typeof at === 'number' ? at : Date.parse(at ?? '');
  return Number.isFinite(t) ? Math.floor(t / DAY_MS) : null;
};
const NOTHING = { store: newCellStore(), freq: buildFrequencies([]) };
/**
 * The response rates and shown ranges of EARLIER days, for any decision time. store: the time-tagged shown cells
 * (buildCells); freqDays: [[UTC day 'YYYY-MM-DD' or number, frequencyRowsOfHands of that day]].
 * -> { store, freqDays, at(time) -> { store, freq } }. A decision whose time is unknown reads nothing.
 */
export function forwardSources(store, freqDays) {
  const days = (freqDays ?? []).map(([d, rows]) => [typeof d === 'number' ? d : dayOf(`${d}T00:00:00Z`), rows]).sort((a, b) => a[0] - b[0]);
  const memo = new Map();
  const at = (time) => {
    const day = dayOf(time);
    if (day === null) return NOTHING;
    if (!memo.has(day))
      memo.set(day, {
        store: { ...store, before: day * DAY_MS },
        freq: buildFrequencies(days.filter(([d]) => d !== null && d < day).flatMap(([, rows]) => rows)),
      });
    return memo.get(day);
  };
  return { store, freqDays: days, at };
}
/** What a hand is priced with: earlier days only when the context holds them by day. */
export const sourceFor = (ctx, id, at) => (ctx.forward ? ctx.forward.at(at) : ctx);
/** The spot of a decision for stratified calibration: board texture (paired, three of a suit) and position. */
export function spotOf(walked, j, board) {
  const e = walked[j];
  const nb = BOARD_SIZE[e.street] ?? 0;
  const bd = board.slice(0, nb);
  const ranks = bd.map((c) => Math.floor(c / 4));
  const suits = bd.map((c) => c % 4);
  const paired = new Set(ranks).size < ranks.length;
  const flushy = [0, 1, 2, 3].some((x) => suits.filter((y) => y === x).length >= 3);
  let pos = 'pre';
  if (e.street !== 'preflop') pos = walked.slice(0, j).some((d) => d.street === e.street && !d.forced && d.seat !== e.seat) ? 'ip' : 'oop';
  return { tex: `${paired ? 'paired' : 'unpaired'}${flushy ? '+3suit' : ''}`, pos };
}
/**
 * Fit the continuation cells: { version, cells: { key: [[day, n, residual, pot, residual^2, residual x pot, pot^2,
 * estimate], ...] } }, running sums to the end of each UTC day. rows: knownGround's. A row whose time is not known is left out.
 */
export function fitContinuation(rows) {
  const by = new Map();
  for (const r of rows) {
    const day = dayOf(r.at);
    if (day === null) continue;
    const d = r.realised - r.pred;
    const p = r.potBb;
    const add = [1, d, p, d * d, d * p, p * p, r.pred];
    for (const k of contKeys(r.gv, r.street, r.line, r.strength)) {
      if (!by.has(k)) by.set(k, new Map());
      const c = by.get(k);
      const had = c.get(day);
      if (had) add.forEach((x, i) => (had[i] += x));
      else c.set(day, add.slice());
    }
  }
  const cells = {};
  for (const [k, c] of by) {
    const run = [0, 0, 0, 0, 0, 0, 0];
    cells[k] = [...c.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([day, xs]) => {
        xs.forEach((x, i) => (run[i] += x));
        return [day, ...run];
      });
  }
  return { version: CALIBRATION_VERSION, cells };
}
/**
 * The measured continuation (bb) of a decision, from the UTC days before it; null when unmeasured. The term per pot bb is a
 * ratio of sums (what was lost or won after the line over the pots it was played in); v is its linearised variance, so the
 * term's own uncertainty enters each decision's standard error. meanPred: the cell's average estimate per pot bb.
 */
export function continuationFor(model, { at = null, gv, street, line, strength, potBb }) {
  const day = dayOf(at);
  if (!model || model.version !== CALIBRATION_VERSION || day === null || !(potBb > 0) || strength === null) return null;
  for (const k of contKeys(gv, street, line, strength)) {
    let c = null;
    for (const x of model.cells[k] ?? []) {
      if (x[0] >= day) break;
      c = x;
    }
    if (!c || c[1] < CONTINUATION_MIN_N || !(c[3] > 0)) continue;
    const [, n, s, p, dd, dp, pp, q] = c;
    const m = s / p;
    const v = Math.max(0, dd - 2 * m * dp + m * m * pp) / (p * p);
    return { bb: m * potBb, varBb: v * potBb * potBb, n, key: k, meanPred: q / p };
  }
  return null;
}

/**
 * Known ground: every Horse decision against a single person that really took a line (call, check, bet, raise,
 * all_in; preflop apart), in the replay's base hands, with lineValue's no-further-betting estimate and the realised
 * result (the Horse's chips from that decision on, luck-adjusted for all-ins, as the live arm always was).
 */
export function knownGround(hands, ctx) {
  const rows = [];
  for (const h of hands ?? []) {
    const bb = Number(h.bb);
    if (!(bb > 0) || !/^(nlh|plo4|plo5|plo6)$/.test(String(h.gv ?? ''))) continue;
    const acts = (h.act ?? []).map((a) => a.slice(0, 5));
    const walked = walkHand(acts);
    const players = (h.pl ?? []).map((p) => ({ s: p.s, u: p.u, h: !!p.h }));
    const bySeat = new Map((h.pl ?? []).map((p) => [p.s, p]));
    const facts = new Map((h.facts ?? []).map((f) => [f.u, f]));
    const board = cardsOf(h.cc ?? []);
    for (let j = 0; j < walked.length; j++) {
      const e = walked[j];
      if (e.forced || !STREETS.includes(e.street) || e.origin !== 'horse_policy') continue;
      const me = bySeat.get(e.seat);
      if (!me || !me.h) continue;
      const line = e.act === 'all_in' && e.aggressive ? 'all_in' : e.kind;
      if (!['call', 'check', 'bet', 'raise', 'all_in'].includes(line)) continue;
      const ow = opponentAt({ players }, walked, j);
      if (ow.multiway || !ow.opp || ow.opp.isHorse) continue;
      const f = facts.get(me.u);
      const hc = cardsOf(me.cards ?? []);
      const nb = BOARD_SIZE[e.street];
      if (!f || hc.length < 2 || board.length < nb) continue;
      const realisedRaw = (Number(f.ret) - Number(f.inv) + e.invBefore) / bb;
      const realised = f.ev === null || f.ev === undefined ? realisedRaw : Number(f.ev) + e.invBefore / bb;
      const table = equityTable(hc, board.slice(0, nb), 120, `${h.id}|${e.i}`);
      const lv = lineValue({
        gv: h.gv,
        line,
        P: e.potBefore,
        C: e.toCall,
        A: ['bet', 'raise', 'all_in'].includes(line) ? e.added : null,
        street: e.street,
        opp: ow.opp,
        closes: ow.closes,
        eqTable: table,
        betLine: ow.bet?.line ?? 'bet',
        betBucket: ow.bet?.bucket ?? null,
        store: sourceFor(ctx, h.id, h.ca).store,
        freq: sourceFor(ctx, h.id, h.ca).freq,
        handId: h.id,
      });
      if (lv.value === null) continue;
      const row = {
        id: h.id,
        at: h.ca ?? null,
        ...spotOf(walked, j, board),
        oppU: ow.opp.u,
        gv: h.gv,
        street: e.street,
        line,
        type: lineTypeOf(line, e.street),
        strength: tableStrength(table),
        potBb: (e.potBefore + e.toCall) / bb,
        bucket: ['bet', 'raise', 'all_in'].includes(line) && e.street !== 'preflop' ? sizeBucket((e.added - e.toCall) / Math.max(e.potBefore + e.toCall, 1e-9)) : null,
        pred: lv.value / bb,
        realised,
      };
      // what the bootstrap needs to price the line again with resampled response rates and shown ranges (not saved)
      Object.defineProperty(row, '_args', {
        enumerable: false,
        value: {
          bb,
          gv: h.gv,
          line,
          P: e.potBefore,
          C: e.toCall,
          A: ['bet', 'raise', 'all_in'].includes(line) ? e.added : null,
          street: e.street,
          opp: ow.opp,
          closes: ow.closes,
          eqTable: table,
          betLine: ow.bet?.line ?? 'bet',
          betBucket: ow.bet?.bucket ?? null,
          handId: h.id,
        },
      });
      rows.push(row);
    }
  }
  return rows;
}

/** The known-ground row as the judge reads it (horse-calibration-lib.mjs), with the measured play after the line. */
function groundOf(r, model) {
  const c = continuationFor(model, r);
  if (!c) return null;
  return {
    id: r.id,
    who: r.oppU,
    pot: r.potBb,
    pred: r.pred + c.bb,
    real: r.realised,
    // beyond the cell's average estimate, and the cell's average result: both from earlier days, per pot
    info: r.pred - c.meanPred * r.potBb,
    base: c.meanPred * r.potBb + c.bb,
  };
}
/**
 * Calibration on known ground, cell by cell (game, street, line and the Horse's strength band; after the flop also each
 * size of a wager): the outcome of horse-calibration-lib.mjs judgeCalibration on every decision, each predicted from earlier
 * days. The context must price by earlier days too (ctx.forward): otherwise no cell can be told. Sets ctx.continuation and
 * ctx.knownGround (rows, with `ground` as judged). -> Map(calibrationKey -> judged cell + { unmeasured })
 */
export function calibrationTable(hands, ctx, { rows = null } = {}) {
  const kg = rows ?? knownGround(hands, ctx);
  const model = fitContinuation(kg);
  ctx.continuation = model;
  Object.defineProperty(ctx, 'knownGround', { value: kg, enumerable: false, configurable: true, writable: true });
  const by = new Map();
  for (const r of kg) {
    const g = groundOf(r, model);
    Object.defineProperty(r, 'ground', { value: g, enumerable: false, writable: true, configurable: true });
    const keys = [calibrationKey(r.gv, r.street, r.line, strengthBand(r.strength ?? 0))];
    if (r.bucket) keys.push(calibrationKey(r.gv, r.street, r.line, `size ${r.bucket}`));
    for (const k of keys) {
      if (!by.has(k)) by.set(k, { ground: [], unmeasured: 0 });
      if (g) by.get(k).ground.push(g);
      else by.get(k).unmeasured += 1;
    }
  }
  const out = new Map();
  for (const [k, c] of by) {
    const j = judgeCalibration(c.ground);
    if (!ctx.forward && j.outcome === 'calibrated')
      Object.assign(j, { outcome: 'cannot be told', why: 'priced with hands of its own and later days (no history by day)' });
    out.set(k, { ...j, unmeasured: c.unmeasured });
  }
  return out;
}

/** The calibration as text: how many cells came out each way, then every cell that is calibrated or biased. */
export function formatCalibration(cal) {
  const rows = [...(cal ?? new Map()).entries()];
  const count = (o) => rows.filter(([, c]) => c.outcome === o).length;
  const x = (c) => (c.error === null ? '-' : `${c.error >= 0 ? '+' : ''}${c.error.toFixed(3)} +/- ${Number.isFinite(c.se) ? c.se.toFixed(3) : '-'}`);
  const lines = [
    `Estimator calibration (known ground: Horse decisions against one person that really took the line, each predicted from earlier days only; predicted minus realised, per pot). ${rows.length} cells: ${OUTCOMES.map((o) => `${o} ${count(o)}`).join(', ')}. A changed decision is valued only when every estimated line of it is calibrated in its own cell; "cannot be told" is not a pass and not an alarm.`,
    '',
    '| Cell | Outcome | Error | Can hide | n | People | Why |',
    '|---|---|---|---|---|---|---|',
  ];
  const told = rows.filter(([, c]) => c.outcome !== 'cannot be told');
  const near = rows
    .filter(([, c]) => c.outcome === 'cannot be told' && c.hides !== null && c.n >= CONTINUATION_MIN_N)
    .sort((a, b) => a[1].hides - b[1].hides)
    .slice(0, 10);
  for (const [k, c] of told.sort((a, b) => OUTCOMES.indexOf(b[1].outcome) - OUTCOMES.indexOf(a[1].outcome) || b[1].n - a[1].n).concat(near))
    lines.push(`| ${k.replace(/\|/g, ' ')} | ${c.outcome} | ${x(c)} | ${Number.isFinite(c.hides) ? c.hides.toFixed(2) : '-'} | ${c.n} | ${c.people} | ${c.why} |`);
  if (count('cannot be told') > near.length) lines.push('', `${count('cannot be told') - near.length} more cells cannot be told.`);
  return lines.join('\n');
}

/** The Horse's equity table for a decision, cached (the bootstrap values the same decisions in every draw). */
const _tables = new Map();
function cachedTable(hc, board, seedText) {
  const k = `${seedText}|${hc.join(',')}|${board.join(',')}`;
  let t = _tables.get(k);
  if (!t) {
    if (_tables.size > 200000) _tables.clear();
    t = equityTable(hc, board, 120, seedText);
    _tables.set(k, t);
  }
  return t;
}

/**
 * THE FULL STANDARD ERROR (lead-19, Dec 11 6:05 PM): the bootstrap resamples the whole valuation. In each draw every
 * hand gets a Poisson(1) weight from its id (the same weight wherever the hand appears): the option's changed hands,
 * the shown hands behind the ranges, and the known ground behind the measured play after the line; every response
 * count is redrawn as Poisson(count). The ranges, response rates and continuation terms (cross-fit kept) are refitted
 * inside the draw and the option's decisions are valued again. The full SE is the spread of the draw means.
 */
export const BOOTSTRAP_DRAWS = 50;
const POISSON1 = [0.36788, 0.73576, 0.9197, 0.98101, 0.99634, 0.99941, 0.99992];
export function weightOf(draw, id) {
  const u = rng(`boot|${draw}|${id}`)();
  let k = 0;
  while (k < POISSON1.length && u > POISSON1[k]) k++;
  return k;
}
function poissonN(n, rnd) {
  if (!(n > 0)) return 0;
  if (n < 30) {
    const L = Math.exp(-n);
    let k = 0;
    let p = 1;
    do {
      k++;
      p *= rnd();
    } while (p > L);
    return k - 1;
  }
  const g = Math.sqrt(-2 * Math.log(Math.max(rnd(), 1e-12))) * Math.cos(2 * Math.PI * rnd());
  return Math.max(0, Math.round(n + Math.sqrt(n) * g));
}
/** The pricing context of bootstrap draw d (ranges, response rates and continuation refitted). */
export function bootContext(ctx, d) {
  const boot = ctx.boot;
  const resampleStore = (from) => {
    const store = newCellStore();
    for (const [k, list] of from.cells) {
      const [u, st, line, b] = k.split('|');
      const isHorse = from.group.get(u);
      for (const x of list) for (let i = weightOf(d, x.id); i > 0; i--) store.add(u, isHorse, st, line, b, x.id, x.p, x.t);
    }
    return store;
  };
  const resampleRows = (rows, tag) => {
    const rnd = rng(`boot|${d}|freq|${tag}`);
    return (rows ?? []).map((r) => [r[0], r[1], r[2], r[3], r[4], r[5], poissonN(Number(r[6]), rnd)]);
  };
  const forward = ctx.forward
    ? forwardSources(resampleStore(ctx.forward.store), ctx.forward.freqDays.map(([day, rows]) => [day, resampleRows(rows, day)]))
    : null;
  const one = forward ? null : { store: resampleStore(ctx.store), freq: buildFrequencies(resampleRows(ctx.freqRows, 'all')) };
  const src = (id, at) => (forward ? forward.at(at) : one);
  if (ctx.continuation && !boot.models[d]) {
    const rows = [];
    for (const r of boot.kgRows) {
      const w = weightOf(d, r.id);
      if (!w || !r._args) continue;
      const sb = src(r.id, r.at);
      const lv = lineValue({ ...r._args, store: sb.store, freq: sb.freq });
      if (lv.value === null) continue;
      for (let i = 0; i < w; i++) rows.push({ ...r, pred: lv.value / r._args.bb });
    }
    boot.models[d] = fitContinuation(rows);
  }
  return {
    ...(forward ? { forward } : one),
    continuation: ctx.continuation ? boot.models[d] : undefined,
    calibration: ctx.calibration,
  };
}
const sdOf = (xs) => {
  if (xs.length < 2) return null;
  const m = xs.reduce((a, b) => a + b, 0) / xs.length;
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1));
};
/** The full SE of one option's people mean (all, and without the top person `top`), over ctx.boot.B draws. */
export function bootstrapOption(hands, top, ctx) {
  const B = ctx.boot.B ?? BOOTSTRAP_DRAWS;
  const alls = [];
  const wos = [];
  for (let d = 0; d < B; d++) {
    const cb = bootContext(ctx, d);
    let sa = 0, na = 0, sw = 0, nw = 0;
    for (const h of hands) {
      const w = weightOf(d, h.id);
      if (!w) continue;
      const withTop = top !== null && peopleIn(h).includes(top);
      for (const d0 of valueHand(h, cb)) {
        const dd = h.sign === -1 ? flipped(d0) : d0;
        if (dd.group !== 'person' || dd.value === null) continue;
        sa += w * dd.value;
        na += w;
        if (!withTop) {
          sw += w * dd.value;
          nw += w;
        }
      }
    }
    if (na) alls.push(sa / na);
    if (nw) wos.push(sw / nw);
  }
  return { all: sdOf(alls), withoutTop: wos.length >= B / 2 ? sdOf(wos) : null, draws: B };
}

/**
 * STRATIFIED CALIBRATION FOR A FLAG (lead-19, Dec 11 6:50 PM). Before an option can be a rollback candidate, the
 * estimator must reproduce what really happened in the option's own spots: for each estimated arm (OFF and ON), the
 * known-ground decisions of the same game, street, line, Horse strength band, position and board texture
 * (and, when one person supplies >= 50% of the changes, against him), weighted as the option's changes are spread over
 * those strata. Each arm is judged by the same judge as the cells (horse-calibration-lib.mjs) and every stratum it uses must
 * hold >= 30 known decisions. Otherwise the option is NOT JUDGEABLE (spot not calibrated).
 */
export function spotCalibration(decs, ctx, { topU = null, topShare = 0 } = {}) {
  const kg = ctx.knownGround ?? [];
  const against = topU && topShare >= 0.5 ? topU : null;
  const key = (gv, street, line, band, pos, tex) => `${calibrationKey(gv, street, line, band)}|${pos}|${tex}`;
  const idx = new Map();
  for (const r of kg) {
    if (!r.ground) continue;
    if (against && r.oppU !== against) continue;
    const k = key(r.gv, r.street, r.line, strengthBand(r.strength ?? 0), r.pos, r.tex);
    if (!idx.has(k)) idx.set(k, []);
    idx.get(k).push(r.ground);
  }
  const arms = {};
  for (const d of decs) {
    if (d.group !== 'person' || d.value === null || !d.spot) continue;
    for (const [arm, line] of [['OFF', d.offLine], ['ON', d.onLine]]) {
      if (!line || line === 'fold') continue;
      const k = key(d.spot.gv, d.street, line, d.spot.band, d.spot.pos, d.spot.tex);
      (arms[arm] ??= new Map()).set(k, (arms[arm].get(k) ?? 0) + 1);
    }
  }
  const out = { ok: Object.keys(arms).length > 0, against: !!against, arms: {} };
  for (const [arm, ws] of Object.entries(arms)) {
    const thin = [];
    const rows = [];
    for (const [k, w] of ws) {
      const xs = idx.get(k) ?? [];
      if (xs.length < CONTINUATION_MIN_N) thin.push(`${k} n ${xs.length}`);
      for (const x of xs) rows.push({ ...x, w: w / xs.length });
    }
    const judged = judgeCalibration(rows, { onePerson: !!against });
    if (!ctx.forward && judged.outcome === 'calibrated')
      Object.assign(judged, { outcome: 'cannot be told', why: 'priced with hands of its own and later days (no history by day)' });
    const ok = thin.length === 0 && judged.outcome === 'calibrated';
    out.arms[arm] = { strata: ws.size, thin, ...judged, ok };
    if (!ok) out.ok = false;
  }
  const words = Object.entries(out.arms)
    .map(([arm, a]) =>
      a.thin.length
        ? `${arm} arm: ${a.thin.length} of ${a.strata} strata have fewer than ${CONTINUATION_MIN_N} known decisions${against ? ' against the dominant person' : ''} (e.g. ${a.thin[0]})`
        : `${arm} arm: ${a.outcome} over ${a.strata} strata: ${a.why}`
    )
    .join('; ');
  out.words = words || 'no estimated arm';
  return out;
}

/**
 * LIVE CHECK (lead-19, Dec 11 6:50 PM): with the option on live, the live hand should have taken the replayed ON
 * action. The share of changed decisions where it took the OFF action or neither; above 20% the replay does not match
 * live and the option is NOT JUDGEABLE by the replay. rp: readReplayRoot's entry (hands carry sign -1 when the live
 * hand took the OFF arm).
 */
export const LIVE_MISMATCH_MAX = 0.2;
export function liveCheck(rp) {
  const hands = rp?.hands ?? [];
  const on = hands.filter((h) => (h.sign ?? 1) === 1).length;
  const off = hands.filter((h) => h.sign === -1).length;
  const neither = rp?.neither ?? 0;
  const n = on + off + neither;
  return { n, on, off, neither, share: n ? (off + neither) / n : 0, ok: !n || (off + neither) / n <= LIVE_MISMATCH_MAX };
}

/** Build the pricing context from the shown-history hands and the frequency rows. */
export function pricingContext(shownHands, freqRows) {
  return { store: buildCells(shownHands), freq: buildFrequencies(freqRows), freqRows: freqRows ?? [], memo: new Map() };
}

const iso = (ms) => new Date(ms).toISOString();
const GV = "('nlh','plo4','plo5','plo6','plo8')";

/** Does the pointer table exist? (one SELECT) */
export const pointerTableSql = () =>
  `SELECT to_regclass('public.${POINTER_TABLE}') IS NOT NULL AS has_pointers`;

/**
 * The receipt hands of the given options in [sinceMs, untilMs) (people hands), with what v2 needs to price them:
 * board, the Horses' own cards (ca_hand_facts), the cards shown at showdown (never a mucked or unshown hand), the
 * decision pointers when the table exists. options null = every option ON now ('on_at' = its last switch ON).
 */
export function buildReceiptHandsSql({ sinceMs, untilMs, options = null, recentDays = null, withPointers = false }) {
  if (!Number.isFinite(sinceMs) || !Number.isFinite(untilMs)) throw new Error('invalid window');
  const u = iso(untilMs);
  const s = iso(sinceMs);
  const optSql =
    options === 'recent'
      ? `SELECT a.option, max(a.changed_at) AS on_at FROM public.ca_horse_style_switch_audit a
           JOIN public.ca_horse_style_switch s ON s.option = a.option AND s.state = 'on'
          WHERE a.new_state = 'on' AND a.changed_at >= timestamptz '${u}' - interval '${Number(recentDays)} days' AND a.changed_at < timestamptz '${u}'
          GROUP BY a.option`
      : `SELECT s.option, (SELECT max(a.changed_at) FROM public.ca_horse_style_switch_audit a WHERE a.option = s.option AND a.new_state = 'on') AS on_at
           FROM public.ca_horse_style_switch s WHERE s.state = 'on'`;
  const ptr = withPointers
    ? `'pointers', (SELECT jsonb_agg(jsonb_build_object('receipt', d.receipt, 'ord', d.action_ordinal, 'street', d.street, 'seat', d.seat, 'off', d.off_action))
                      FROM public.${POINTER_TABLE} d WHERE d.hand_id = h.id AND d.receipt = r.receipt),`
    : '';
  return `WITH sw AS (${optSql})
SELECT jsonb_build_object(
  'options', (SELECT coalesce(jsonb_agg(jsonb_build_object('option', sw.option, 'on_at', sw.on_at) ORDER BY sw.option), '[]'::jsonb) FROM sw),
  'hands', (SELECT coalesce(jsonb_agg(jsonb_build_object(
      'id', h.id, 'at', h.created_at, 'gv', h.game_variant, 'tournament', h.tournament_id IS NOT NULL, 'bb', h.big_blind,
      'receipt', r.receipt, 'decisions', r.decisions, ${ptr}
      'cc', to_jsonb(h.community_cards),
      'players', (SELECT jsonb_agg(jsonb_build_object('s', (p->>'seat')::int, 'u', p->>'userId', 'h', coalesce((SELECT pr.is_horse FROM public.profiles pr WHERE pr.id = CASE WHEN p->>'userId' ~ '^[0-9a-f-]{36}$' THEN (p->>'userId')::uuid END), false)))
                    FROM jsonb_array_elements(h.players) p),
      'acts', (SELECT jsonb_agg(jsonb_build_array((a->>'seat')::int, a->>'action', a->'amount', a->>'stage', a->>'origin') ORDER BY o)
                 FROM jsonb_array_elements(h.actions) WITH ORDINALITY x(a, o)),
      'horseCards', (SELECT jsonb_object_agg(f.user_id, f.hole_cards) FROM public.ca_hand_facts f
                      WHERE f.hand_id = h.id AND f.hole_cards IS NOT NULL AND (SELECT pr.is_horse FROM public.profiles pr WHERE pr.id = f.user_id)),
      'facts', (SELECT jsonb_agg(jsonb_build_object('u', f.user_id, 'inv', f.invested, 'ret', f.returned, 'ev', f.ev_net_bb))
                  FROM public.ca_hand_facts f WHERE f.hand_id = h.id)) ORDER BY h.created_at), '[]'::jsonb)
    FROM sw
    JOIN public.ca_horse_hand_receipts r ON split_part(r.receipt, ':', 1) = sw.option
    JOIN public.hand_history h ON h.id = r.hand_id AND h.has_human
     AND h.created_at >= greatest(coalesce(sw.on_at, timestamptz '${s}'), timestamptz '${s}') AND h.created_at < timestamptz '${u}')
) AS guard`;
}

/** One UTC day of hands with people, compact (the opponents' records): actions, seats, board, and the cards shown at
 * showdown only (never a mucked or unshown hand, never a seat's dealt cards). */
export function buildHistoryDaySql(dayIso) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dayIso)) throw new Error('day must be YYYY-MM-DD');
  return `SELECT coalesce(jsonb_agg(jsonb_build_object('id', h.id, 'gv', h.game_variant, 'bb', h.big_blind, 'cc', to_jsonb(h.community_cards),
   'ca', h.created_at, 'shown', CASE WHEN jsonb_typeof(h.showdown) = 'array' AND jsonb_array_length(h.showdown) > 0 THEN
              (SELECT coalesce(jsonb_object_agg(sd->>'user_id', h.hole_cards->(sd->>'user_id')), '{}'::jsonb) FROM jsonb_array_elements(h.showdown) sd
                WHERE (sd->>'mucked')::boolean IS NOT TRUE AND h.hole_cards ? (sd->>'user_id')) ELSE '{}'::jsonb END,
   'pl', (SELECT jsonb_agg(jsonb_build_object('s', (p->>'seat')::int, 'u', p->>'userId', 'h', coalesce((SELECT pr.is_horse FROM public.profiles pr WHERE pr.id = CASE WHEN p->>'userId' ~ '^[0-9a-f-]{36}$' THEN (p->>'userId')::uuid END), false)))
            FROM jsonb_array_elements(h.players) p),
   'act', (SELECT jsonb_agg(jsonb_build_array((a->>'seat')::int, a->>'action', a->'amount', a->>'stage', a->>'origin') ORDER BY o)
             FROM jsonb_array_elements(h.actions) WITH ORDINALITY x(a, o)))), '[]'::jsonb) AS history
  FROM public.hand_history h
 WHERE h.has_human AND h.game_variant IN ${GV}
   AND h.created_at >= timestamptz '${dayIso} 00:00+00' AND h.created_at < timestamptz '${dayIso} 00:00+00' + interval '1 day'`;
}

const f1 = (x) => (x === null || x === undefined ? '-' : `${x >= 0 ? '+' : ''}${Number(x).toFixed(1)}`);
export const msV = (s) =>
  s && s.n ? `${f1(s.mean)} +/- ${s.se === null || s.se === undefined ? '-' : s.se.toFixed(1)} bb (n ${s.n})` : 'n 0';
export const chicago = (t) =>
  t
    ? new Date(t).toLocaleString('en-US', { timeZone: 'America/Chicago', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
    : '-';
export const verdictText = (r) => (r.verdict === 'NOT JUDGEABLE' ? `NOT JUDGEABLE (${r.changed})` : r.verdict);
const topReasons = (r, k = 3) =>
  Object.entries(r.reasons)
    .sort((a, b) => b[1] - a[1])
    .slice(0, k)
    .map(([w, n]) => `${w} ${n}`)
    .join('; ') || '-';

/** Text report of guard v2 rows. */
export function formatGuardV2Text(rows, { untilMs, days, title } = {}) {
  const out = [];
  out.push(title ?? `# Option guard v2: options switched ON in the ${days} days to ${chicago(untilMs)} Chicago and still on`);
  out.push('');
  out.push(
    `Rule: ROLLBACK-CANDIDATE when the valued changed decisions against people are below zero by more than ${FLAG_SE} SE over >= ${MIN_N} (all people, or without the top person). Values: the Horse's chips from the changed decision on, ON (played) minus OFF (estimated), bb. It only reports; it never changes a switch.`
  );
  out.push('');
  out.push('| Option | ON since | Changed (kind) | Located | Valued | People | Without top person | Top person | Vs Horses | Verdict | Not valued (top reasons) |');
  out.push('|---|---|---|---|---|---|---|---|---|---|---|');
  for (const r of rows)
    out.push(
      `| ${r.option} | ${chicago(r.onSince)} | ${r.changed} (${Object.entries(r.kinds).map(([k, v]) => `${k} ${v}`).join(', ') || '-'}) | ${Object.entries(r.located).map(([k, v]) => `${k} ${v}`).join(', ') || '-'} | ${r.valued} | ${msV(r.people.all)} | ${msV(r.people.withoutTop)} | ${r.people.top.key ?? '-'} ${Math.round(100 * r.people.top.share)}%: ${msV(r.people.top)} | ${msV(r.horses)} | ${verdictText(r)} | ${topReasons(r)} |`
    );
  return out.join('\n');
}

const layerCell = (r) => (r ? `${r.changed}/${r.valued}: ${msV(r.people.all)}; without top ${msV(r.people.withoutTop)}` : '-');
/**
 * Guard v2 text with both layers. rows: [{ option, onSince, rec, rp, verdict, basis, why }] (worst first).
 */
export function formatLayeredGuardText(rows, { untilMs, days }) {
  const out = [];
  out.push(`# Option guard v2: options switched ON in the ${days} days to ${chicago(untilMs)} Chicago and still on (${rows.length})`);
  out.push('');
  out.push(
    `Rule: ROLLBACK-CANDIDATE when the valued changed decisions against people are below zero by more than ${FLAG_SE} SE over >= ${MIN_N} (all people, or without the top person); WATCH at ${WATCH_SE} SE over >= ${MIN_N}, or ${FLAG_SE} SE on fewer. Values: the Horse's chips from the changed decision on, ON minus OFF, in big blinds per changed decision; both arms are valued by the same estimator against that opponent's own shown hands in the same game (when the replaced action is a fold, the played arm is its realised result against 0), and a line type the estimator does not reproduce on known ground is not used (calibration table below). Cells are changed/valued: people mean +/- SE (n); without the top person. Records = the engine's per-hand records; replay = every decision where the option acted, replayed with the option off. It only reports; it never changes a switch.`
  );
  out.push('');
  out.push('| Option | ON since | Verdict | Judged by | Records | Replay | Top person (share of changed hands): his decisions | Vs Horses | Not judgeable because |');
  out.push('|---|---|---|---|---|---|---|---|---|');
  for (const r of rows) {
    const lead = r.rp?.row && r.rp.row.people.all.n >= (r.rec?.people.all.n ?? 0) ? r.rp.row : (r.rec ?? r.rp?.row ?? null);
    out.push(
      `| ${r.option} | ${chicago(r.onSince)} | ${r.verdict} | ${r.basis} | ${layerCell(r.rec)} | ${r.rp?.row ? layerCell(r.rp.row) : (r.rp?.status ? (r.rp.status.replayed ? `acted ${r.rp.status.actedNodes}, changed ${r.rp.changed ?? 0}` : 'not replayed') : '-')} | ${lead?.people.top.key ? `${lead.people.top.key} ${Math.round(100 * lead.people.top.share)}%: ${msV(lead.people.top)}` : '-'} | ${lead ? msV(lead.horses) : '-'} | ${r.why ?? '-'} |`
    );
  }
  return out.join('\n');
}
export const rankVerdict = (v) => ({ 'ROLLBACK-CANDIDATE': 3, WATCH: 2, OK: 1, 'NOT JUDGEABLE': 0 })[v] ?? 0;
