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
    const spot = { fam: /^plo/.test(String(hand.gv)) ? 'plo' : 'nlh', ...spotOf(walked, loc.j, board), band: strengthBand(tableStrength(table) ?? 0) };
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
    // the calibration gate: an estimate of a line type that does not reproduce what really happened is not used
    const gate = ctx.calibration ? [rc.from, onLine].filter((l) => l !== 'fold').map((l) => [l, ctx.calibration.get(lineTypeOf(l, e.street))]) : [];
    let failed = gate.find(([, c]) => !c || !c.ok);
    // a change of size only: both sizes must be calibrated on their own (by the size bucket of each wager)
    if (!failed && ctx.calibration && rc.from === onLine && ['bet', 'raise', 'all_in'].includes(onLine) && e.street !== 'preflop') {
      const c = ctx.calibration.get(lineTypeOf(onLine, e.street));
      const bOff = sizeBucket((A - C) / Math.max(P + C, 1e-9));
      const bOn = sizeBucket((e.added - C) / Math.max(P + C, 1e-9));
      // per street and size bucket (lead-19, Dec 11): where Horses really bet or raised that size on that street
      const bad = [bOff, bOn].find((b) => !c?.bySize?.[`${e.street} ${b}`]?.ok);
      if (bad) {
        const z = c?.bySize?.[`${e.street} ${bad}`];
        out.push({
          ...row,
          value: null,
          onSide: onV,
          why: `size change: the estimator is not calibrated for a ${e.street} ${onLine} of ${bad} of the pot${z ? ` (predicted minus realised ${fmtCal(z)})` : ' (no known decisions)'}`,
        });
        continue;
      }
    }
    if (failed) {
      const c = failed[1];
      out.push({
        ...row,
        value: null,
        onSide: onV,
        why: `estimator uncalibrated for ${lineTypeOf(failed[0], e.street)}${c ? ` (predicted minus realised ${fmtCal(c)})` : ' (no calibration sample)'}`,
      });
      continue;
    }
    out.push({
      ...row,
      value: (lvOn.value - lv.value) / bb,
      var: ((lv.var ?? 0) + (lvOn.var ?? 0)) / (bb * bb),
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
  const uncalibrated = decs.filter((d) => d.value === null && /^estimator uncalibrated/.test(d.why ?? '')).length;
  if (uncalibrated * 2 > decs.length) verdict = 'NOT JUDGEABLE';
  else if (uncalibrated && verdict === 'ROLLBACK-CANDIDATE') verdict = 'WATCH';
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
    if (row.verdict === 'ROLLBACK-CANDIDATE' && ctx.knownGround) {
      const sc = spotCalibration(decs, ctx, { topU: top, topShare: row.people.top.share });
      row = { ...row, spotCalibration: sc };
      if (!sc.ok) {
        const njWhy = `spot uncalibrated (it was a rollback candidate on the pooled calibration: ${msV(row.people.all)}): ${sc.words}`;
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
const fmtCal = (c) => `${c.mean >= 0 ? '+' : ''}${c.mean.toFixed(1)} +/- ${c.se === null ? '-' : c.se.toFixed(1)} bb (n ${c.n})`;
export const CALIBRATION_SE = 1;
export const CALIBRATION_MIN_N = 30;

/**
 * THE PLAY AFTER THE LINE, MEASURED (lead-19 order, Dec 11 5:20 PM). lineValue prices a line as if nothing were bet
 * after it. What really follows (his bets, checks and raises on the streets to come, and the Horse's own policy
 * answering them) is measured on known ground: every Horse decision against one person that really took a line, in
 * the replay's base hands. The continuation term of a state is the mean of (realised - no-further-betting estimate)
 * per pot big blind (a ratio of sums), in cells of game family (Hold'em / Omaha), street, line and the Horse's strength on that board (its
 * equity against a random holding, four bands). It is CROSS-FITTED: hands are split in two halves by their id, and a
 * hand is always valued with the half it is not in, so the calibration below is measured out of sample. A state with
 * fewer than 30 known decisions in its cell (and in its coarser cell without the strength band) has no measured
 * continuation and is not valued: the guard never extrapolates the play after a line into states the Horse never
 * reached with it.
 */
export const CONTINUATION_MIN_N = 30;
export const strengthBand = (s) => (s < 0.35 ? 's<35' : s < 0.5 ? 's35-50' : s < 0.65 ? 's50-65' : 's>=65');
export const tableStrength = (table) => (table && table.length ? table.reduce((a, [, e]) => a + e, 0) / table.length : null);
const contKeys = (gv, street, line, strength) => {
  const fam = /^plo/.test(String(gv)) ? 'plo' : 'nlh';
  const base = `${fam}|${street}|${line === 'allin' ? 'all_in' : line}`;
  return [`${base}|${strengthBand(strength)}`, base];
};
/** The response rates and shown ranges a hand is priced with: those of the other date block when they were built. */
export const sourceFor = (ctx, id, at) => (ctx.folds ? ctx.folds[1 - foldOf(id, at)] : ctx);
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
/** Which half of the known ground a hand is in (by its date block, else its id). */
export const FOLD_BLOCK_DAYS = 3;
export function foldOf(id, at = null) {
  // by DATE BLOCK when the time is known (lead-19, Dec 11 6:50 PM): a hand is valued with what was measured on the
  // other blocks of days, never with its own days (alternate 3-day blocks of UTC days)
  const t = at ? Date.parse(at) : NaN;
  if (Number.isFinite(t)) return Math.floor(t / (FOLD_BLOCK_DAYS * 86_400_000)) % 2;
  let h = 0;
  for (const ch of String(id)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h % 2;
}
/** Fit the continuation cells of each half: { folds: [ { key: { n, m } }, { ... } ] }, m = mean residual per pot bb. */
export function fitContinuation(rows) {
  const folds = [{}, {}];
  for (const r of rows) {
    const f = folds[r.fold];
    for (const k of contKeys(r.gv, r.street, r.line, r.strength)) {
      const c = (f[k] ??= { n: 0, s: 0, p: 0, rows: [] });
      c.n += 1;
      c.s += r.realised - r.pred;
      c.p += r.potBb;
      c.rows.push([r.realised - r.pred, r.potBb]);
    }
  }
  // the term per pot bb is a ratio of sums (what was lost or won after the line over the pots it was played in), so
  // that, applied pot by pot, it returns the cell's mean in big blinds
  // v: the variance of the ratio (linearised): sum((resid - m x pot)^2) / (sum pot)^2, so the term's own uncertainty
  // enters each decision's standard error
  for (const f of folds)
    for (const c of Object.values(f)) {
      c.m = c.p > 0 ? c.s / c.p : 0;
      c.v = c.p > 0 ? c.rows.reduce((a, [d, pb]) => a + (d - c.m * pb) ** 2, 0) / (c.p * c.p) : 0;
      delete c.s;
      delete c.p;
      delete c.rows;
    }
  return { folds };
}
/** The measured continuation (bb) for a decision of hand `id`, from the half it is not in; null when unmeasured. */
export function continuationFor(model, { id, at = null, gv, street, line, strength, potBb }) {
  if (!model || !(potBb > 0) || strength === null) return null;
  const f = model.folds[1 - foldOf(id, at)];
  for (const k of contKeys(gv, street, line, strength)) {
    const c = f[k];
    if (c && c.n >= CONTINUATION_MIN_N) return { bb: c.m * potBb, varBb: (c.v ?? 0) * potBb * potBb, n: c.n, key: k };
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
        fold: foldOf(h.id, h.ca),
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

const statOf = (xs) => {
  const n = xs.length;
  const mean = n ? xs.reduce((a, b) => a + b, 0) / n : null;
  const se = n > 1 ? Math.sqrt(xs.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1) / n) : null;
  return { n, mean, se };
};

/**
 * Calibration on known ground, per line type and by street: predicted minus realised, BEFORE (no further betting)
 * and AFTER the measured continuation (cross-fitted). A line type is calibrated when its AFTER mean is within 1 SE of
 * zero over >= 30 decisions (decisions with no measured continuation are counted apart and never enter it). Sets
 * ctx.continuation (the fitted halves) for the valuation. -> Map(lineType -> { n, mean, se, ok, byStreet, before,
 * beforeByStreet, unmeasured })
 */
export function calibrationTable(hands, ctx, { rows = null } = {}) {
  const kg = rows ?? knownGround(hands, ctx);
  const model = fitContinuation(kg);
  ctx.continuation = model;
  Object.defineProperty(ctx, 'knownGround', { value: kg, enumerable: false, configurable: true, writable: true });
  const by = new Map();
  for (const r of kg) {
    const t = r.type;
    if (!by.has(t)) by.set(t, { before: [], after: [], bs: {}, as: {}, sz: {}, unmeasured: 0 });
    const g = by.get(t);
    const d0 = r.pred - r.realised;
    g.before.push(d0);
    (g.bs[r.street] ??= []).push(d0);
    const c = continuationFor(model, r);
    if (!c) {
      g.unmeasured += 1;
      continue;
    }
    const d1 = r.pred + c.bb - r.realised;
    Object.defineProperty(r, 'diff', { value: d1, enumerable: false, writable: true, configurable: true });
    g.after.push(d1);
    (g.as[r.street] ??= []).push(d1);
    if (r.bucket) (g.sz[`${r.street} ${r.bucket}`] ??= []).push(d1);
  }
  const out = new Map();
  for (const [t, g] of by) {
    const st = statOf(g.after);
    const ok = st.n >= CALIBRATION_MIN_N && st.se !== null && Math.abs(st.mean) <= CALIBRATION_SE * st.se;
    const byStreet = Object.fromEntries(Object.entries(g.as).map(([k, xs]) => [k, statOf(xs)]));
    const beforeByStreet = Object.fromEntries(Object.entries(g.bs).map(([k, xs]) => [k, statOf(xs)]));
    // by size of the wager: a change of size only is judged on these (the mean over all sizes says nothing of the
    // difference between two sizes)
    const bySize = Object.fromEntries(
      Object.entries(g.sz).map(([k, xs]) => {
        const z = statOf(xs);
        return [k, { ...z, ok: z.n >= CALIBRATION_MIN_N && z.se !== null && Math.abs(z.mean) <= CALIBRATION_SE * z.se }];
      })
    );
    out.set(t, { ...st, ok, byStreet, bySize, before: statOf(g.before), beforeByStreet, unmeasured: g.unmeasured });
  }
  return out;
}

/** The calibration table as text lines (one per line type, worst first). */
export function formatCalibration(cal) {
  const rows = [...(cal ?? new Map()).entries()].sort((a, b) => Number(a[1].ok) - Number(b[1].ok) || b[1].n - a[1].n);
  const x = (v) => (v && v.n ? `${v.mean >= 0 ? '+' : ''}${v.mean.toFixed(1)} +/- ${v.se === null ? '-' : v.se.toFixed(1)} (n ${v.n})` : 'n 0');
  const streets = (o) => Object.entries(o ?? {}).map(([st, v]) => `${st} ${x(v)}`).join('; ');
  const lines = [
    'Estimator calibration (known ground: Horse decisions against one person that really took the line; predicted minus realised, bb per decision; calibrated when the AFTER mean is within 1 SE of zero over >= 30). BEFORE = no betting after the line; AFTER = with the measured play after the line (cross-fitted: each hand valued with the half of the known ground it is not in):',
    '',
    '| Line type | Before | After | Calibrated | After, by street | After, by size of the wager | Before, by street | No measured continuation |',
    '|---|---|---|---|---|---|---|---|',
  ];
  for (const [t, c] of rows)
    lines.push(
      `| ${t} | ${x(c.before)} | ${x(c)} | ${c.ok ? 'yes' : 'NO: decisions whose arm is this line are NOT JUDGEABLE'} | ${streets(c.byStreet)} | ${Object.entries(c.bySize ?? {}).map(([b, v]) => `${b} ${x(v)}${v.ok ? '' : ' NO'}`).join('; ') || '-'} | ${streets(c.beforeByStreet)} | ${c.unmeasured ?? 0} |`
    );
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
  const resample = (src, tag) => {
    const store = newCellStore();
    for (const [k, list] of src.store.cells) {
      const [u, st, line, b] = k.split('|');
      const isHorse = src.store.group.get(u);
      for (const x of list) for (let i = weightOf(d, x.id); i > 0; i--) store.add(u, isHorse, st, line, b, x.id, x.p);
    }
    const rnd = rng(`boot|${d}|freq|${tag}`);
    const freq = buildFrequencies((src.freqRows ?? []).map((r) => [r[0], r[1], r[2], r[3], r[4], r[5], poissonN(Number(r[6]), rnd)]));
    return { store, freq };
  };
  // the date-block sources are resampled each on its own (a hand is still priced with the other block's)
  const folds = ctx.folds ? ctx.folds.map((f, i) => resample(f, i)) : null;
  const one = folds ? null : resample(ctx, 'all');
  const src = (id, at) => (folds ? folds[1 - foldOf(id, at)] : one);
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
    ...(folds ? { folds } : one),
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
 * known-ground decisions of the same game family, street, line, Horse strength band, position and board texture
 * (and, when one person supplies >= 50% of the changes, against him), weighted as the option's changes are spread over
 * those strata. Each arm's weighted predicted minus realised must be within 1 SE of zero, and every stratum it uses
 * must hold >= 30 known decisions. Otherwise the option is NOT JUDGEABLE (spot uncalibrated).
 */
export function spotCalibration(decs, ctx, { topU = null, topShare = 0 } = {}) {
  const kg = ctx.knownGround ?? [];
  const against = topU && topShare >= 0.5 ? topU : null;
  const key = (fam, street, line, band, pos, tex) => `${fam}|${street}|${line === 'allin' ? 'all_in' : line}|${band}|${pos}|${tex}`;
  const idx = new Map();
  for (const r of kg) {
    if (r.diff === undefined) continue;
    if (against && r.oppU !== against) continue;
    const k = key(/^plo/.test(String(r.gv)) ? 'plo' : 'nlh', r.street, r.line, strengthBand(r.strength ?? 0), r.pos, r.tex);
    if (!idx.has(k)) idx.set(k, []);
    idx.get(k).push(r.diff);
  }
  const arms = {};
  for (const d of decs) {
    if (d.group !== 'person' || d.value === null || !d.spot) continue;
    for (const [arm, line] of [['OFF', d.offLine], ['ON', d.onLine]]) {
      if (!line || line === 'fold') continue;
      const k = key(d.spot.fam, d.street, line, d.spot.band, d.spot.pos, d.spot.tex);
      (arms[arm] ??= new Map()).set(k, (arms[arm].get(k) ?? 0) + 1);
    }
  }
  const out = { ok: true, against: !!against, arms: {} };
  for (const [arm, ws] of Object.entries(arms)) {
    const tot = [...ws.values()].reduce((a, b) => a + b, 0);
    let mean = 0;
    let v = 0;
    const thin = [];
    for (const [k, w] of ws) {
      const xs = idx.get(k) ?? [];
      const st = statOf(xs);
      if (st.n < CALIBRATION_MIN_N || st.se === null) {
        thin.push(`${k} n ${st.n}`);
        continue;
      }
      mean += (w / tot) * st.mean;
      v += (w / tot) ** 2 * st.se ** 2;
    }
    const se = Math.sqrt(v);
    const ok = thin.length === 0 && Math.abs(mean) <= CALIBRATION_SE * se;
    out.arms[arm] = { strata: ws.size, thin, mean: thin.length ? null : mean, se: thin.length ? null : se, ok };
    if (!ok) out.ok = false;
  }
  const words = Object.entries(out.arms)
    .map(([arm, a]) =>
      a.thin.length
        ? `${arm} arm: ${a.thin.length} of ${a.strata} strata have fewer than ${CALIBRATION_MIN_N} known decisions${against ? ' against the dominant person' : ''} (e.g. ${a.thin[0]})`
        : `${arm} arm: predicted minus realised ${a.mean >= 0 ? '+' : ''}${a.mean.toFixed(1)} +/- ${a.se.toFixed(1)} bb over ${a.strata} strata${a.ok ? '' : ' (outside 1 SE)'}`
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
      'players', (SELECT jsonb_agg(jsonb_build_object('s', (p->>'seat')::int, 'u', p->>'userId', 'h', coalesce(pr.is_horse, false)))
                    FROM jsonb_array_elements(h.players) p
                    LEFT JOIN public.profiles pr ON pr.id = CASE WHEN p->>'userId' ~ '^[0-9a-f-]{36}$' THEN (p->>'userId')::uuid END),
      'acts', (SELECT jsonb_agg(jsonb_build_array((a->>'seat')::int, a->>'action', a->'amount', a->>'stage', a->>'origin') ORDER BY o)
                 FROM jsonb_array_elements(h.actions) WITH ORDINALITY x(a, o)),
      'horseCards', (SELECT jsonb_object_agg(f.user_id, f.hole_cards) FROM public.ca_hand_facts f
                       JOIN public.profiles pr ON pr.id = f.user_id AND pr.is_horse WHERE f.hand_id = h.id AND f.hole_cards IS NOT NULL),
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
   'shown', CASE WHEN jsonb_typeof(h.showdown) = 'array' AND jsonb_array_length(h.showdown) > 0 THEN
              (SELECT coalesce(jsonb_object_agg(sd->>'user_id', h.hole_cards->(sd->>'user_id')), '{}'::jsonb) FROM jsonb_array_elements(h.showdown) sd
                WHERE (sd->>'mucked')::boolean IS NOT TRUE AND h.hole_cards ? (sd->>'user_id')) ELSE '{}'::jsonb END,
   'pl', (SELECT jsonb_agg(jsonb_build_object('s', (p->>'seat')::int, 'u', p->>'userId', 'h', coalesce(pr.is_horse, false)))
            FROM jsonb_array_elements(h.players) p
            LEFT JOIN public.profiles pr ON pr.id = CASE WHEN p->>'userId' ~ '^[0-9a-f-]{36}$' THEN (p->>'userId')::uuid END),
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
