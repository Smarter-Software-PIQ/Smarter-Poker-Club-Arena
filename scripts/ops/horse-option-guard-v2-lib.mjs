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
      table = equityTable(hc, board.slice(0, nb), 120, `${hand.id}|${e.i}`);
    const P = e.potBefore;
    const C = e.toCall;
    const offWagers = ['bet', 'raise', 'all_in'].includes(rc.from);
    // what the Horse had already put in on this street is the street's top bet less what it still owes
    const A = !offWagers ? null : offSizeKnown ? Math.max(0, loc.offTo - (e.top - e.toCall)) : assumedOffAdd(hand.gv, P, C);
    const lv = lineValue({
      gv: hand.gv,
      line: rc.from,
      P,
      C,
      A,
      street: e.street,
      opp: ow.opp,
      closes: ow.closes,
      eqTable: table,
      betLine: ow.bet?.line ?? 'bet',
      betBucket: ow.bet?.bucket ?? null,
      store: ctx.store,
      freq: ctx.freq,
      handId: hand.id,
    });
    if (lv.value === null) {
      out.push({ ...row, value: null, onSide: onV, why: lv.why });
      continue;
    }
    out.push({
      ...row,
      value: onV - lv.value / bb,
      var: (lv.var ?? 0) / (bb * bb),
      onSide: onV,
      offSide: lv.value / bb,
      model: `${lv.model}${A === null ? '' : offSizeKnown ? ' (OFF size: the replayed OFF decision)' : " (OFF size assumed: pot raise in Omaha, 3x or 2/3 pot in Hold'em)"}`,
      offSize: A === null ? null : offSizeKnown ? 'replayed' : 'assumed',
      source: lv.source,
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
export function judgeOption(option, hands, decs, hashKey) {
  const count = new Map();
  for (const h of hands) for (const u of new Set(peopleIn(h))) count.set(u, (count.get(u) ?? 0) + 1);
  const [top, topHands] = [...count.entries()].sort((a, b) => b[1] - a[1])[0] ?? [null, 0];
  const pv = (sel) => meanSeV(sel.filter((d) => d.value !== null).map((d) => ({ v: d.value, var: d.var ?? 0 })));
  const people = decs.filter((d) => d.group === 'person');
  const horses = decs.filter((d) => d.group === 'horse');
  const all = pv(people);
  const withoutTop = pv(people.filter((d) => !d.withTop));
  const topOnly = pv(people.filter((d) => d.withTop));
  const hs = pv(horses);
  const kinds = {};
  for (const d of decs) kinds[d.change] = (kinds[d.change] ?? 0) + 1;
  const reasons = {};
  for (const d of decs)
    if (d.value === null) reasons[d.why ?? 'unvalued'] = (reasons[d.why ?? 'unvalued'] ?? 0) + 1;
  const valued = decs.filter((d) => d.value !== null).length;
  const located = {};
  for (const d of decs) located[d.how] = (located[d.how] ?? 0) + 1;
  let verdict = worse(verdictV2(all), verdictV2(withoutTop));
  if (all.n === 0 && withoutTop.n === 0) verdict = 'NOT JUDGEABLE';
  const z = (s) => (s && s.n >= 2 && s.se ? s.mean / s.se : null);
  const zs = [z(all), z(withoutTop)].filter((x) => x !== null);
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
    rows.push({ ...judgeOption(o.option, o.hands, decs, hashKey), onSince: o.on_at, decisions: decs });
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
  if (!rec || !rec.changed) parts.push('records: none in the window');
  else if (!rec.people.all.n && rec.valued) parts.push(`records: ${rec.changed} changed, all against Horses`);
  else parts.push(`records: ${rec.changed} changed, none valued (${top(rec.reasons)})`);
  const st = rp?.status ?? null;
  if (!rp || !st) parts.push('replay: not run for this option');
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

/** Build the pricing context from the shown-history hands and the frequency rows. */
export function pricingContext(shownHands, freqRows) {
  return { store: buildCells(shownHands), freq: buildFrequencies(freqRows), memo: new Map() };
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
    `Rule: ROLLBACK-CANDIDATE when the valued changed decisions against people are below zero by more than ${FLAG_SE} SE over >= ${MIN_N} (all people, or without the top person); WATCH at ${WATCH_SE} SE over >= ${MIN_N}, or ${FLAG_SE} SE on fewer. Values: the Horse's chips from the changed decision on, ON minus OFF, in big blinds per changed decision; one arm is what the live hand played, the other is estimated. Cells are changed/valued: people mean +/- SE (n); without the top person. Records = the engine's per-hand records; replay = every decision where the option acted, replayed with the option off. It only reports; it never changes a switch.`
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
