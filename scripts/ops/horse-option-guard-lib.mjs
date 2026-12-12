/**
 * Option guard (read-only): for every Horse option switched ON in the last 14 days and still on,
 * what did the decisions it changed against people earn, from the changed decision onward?
 *
 * Cheap layer (this file): the option's own live receipts (ca_horse_hand_receipts, one row per hand:
 * `option:from>to` and how many decisions it changed) joined to the hand's actions and ca_hand_facts.
 * In each receipt hand the changed decision is the Horse decision whose live action is the receipt's
 * `to`; its value is the Horse's chips from that decision on (returned - invested + invested before
 * it, luck-adjusted with ev_net_bb when the hand had an all-in). That is ON minus OFF exactly when the
 * OFF action is a fold (worth 0 from there). For any other `from` the OFF side is unknown here and the
 * decision is counted but left to the replay layer (horse-option-guard-replay.sh).
 *
 * Rule (lane lead-18): ROLLBACK-FLAG when the changed decisions' mean is below zero by more than
 * 2 SE over >= 30 valued changed decisions, judged with all people and without the top person
 * (the person in most of the option's changed hands); the top person is reported apart and never
 * clears a flag. WATCH: below zero by more than 1 SE over >= 30, or by more than 2 SE on fewer than
 * 30. Otherwise OK. An option none of whose changed decisions can be valued here is NOT JUDGED, with
 * the reason; a turn or river call the option removed (call>fold) is valued by the replay layer.
 * The guard only reports. It never changes a switch.
 *
 * docs/ops/horse-exploit-alarm-and-option-guard.md
 */

export const GUARD_DAYS = 14;
export const MIN_N = 30;
export const FLAG_SE = 2;
export const WATCH_SE = 1;
export const VERDICTS = Object.freeze(['NOT JUDGED', 'OK', 'WATCH', 'ROLLBACK-FLAG']);

const ACTION_ALIASES = { allin: 'all_in' };
export const normAction = (a) => ACTION_ALIASES[a] ?? a;

/** `option:from>to` -> { option, from, to } (null when malformed). */
export function parseReceipt(r) {
  const m = /^([A-Za-z0-9]+):([a-z_]+)>([a-z_]+)$/.exec(String(r ?? ''));
  return m ? { option: m[1], from: normAction(m[2]), to: normAction(m[3]) } : null;
}

/** mean, standard error, n */
export function meanSe(xs) {
  const n = xs.length;
  if (!n) return { n: 0, mean: null, se: null };
  const mean = xs.reduce((s, x) => s + x, 0) / n;
  if (n < 2) return { n, mean, se: null };
  const v = xs.reduce((s, x) => s + (x - mean) ** 2, 0) / (n - 1);
  return { n, mean, se: Math.sqrt(v / n) };
}

/** The lane rule on one sample: { n, mean, se } -> OK | WATCH | ROLLBACK-FLAG */
export function verdictOf(s, { min = MIN_N } = {}) {
  if (!s || !s.n || s.mean === null || s.mean === undefined) return 'NOT JUDGED';
  const se = s.se ?? Infinity;
  if (s.n >= min && s.mean + FLAG_SE * se < 0) return 'ROLLBACK-FLAG';
  if (s.n >= min && s.mean + WATCH_SE * se < 0) return 'WATCH';
  if (s.n < min && s.mean + FLAG_SE * se < 0) return 'WATCH';
  return 'OK';
}

/** The option's verdict: the worse of all people and people without the top person (the top person never clears a flag). */
export function optionVerdict({ all, withoutTop }) {
  const order = (v) => VERDICTS.indexOf(v);
  return [verdictOf(all), verdictOf(withoutTop)].sort((a, b) => order(b) - order(a))[0];
}

const FORCED = new Set([
  'sb',
  'bb',
  'post',
  'post_sb',
  'post_bb',
  'blind',
  'straddle',
  'ante',
  'bomb_ante',
  'dead',
]);
const TO = new Set(['bet', 'raise', 'all_in', 'allin']);

/**
 * Walk the actions ([seat, action, amount, stage, origin]); every entry gets invBefore (the seat's chips
 * in before it) and facing (the seat of the street's last bet or raise before it, or null).
 */
export function walkActions(acts) {
  const inv = new Map();
  let stc = new Map();
  let street = null;
  let facing = null;
  const out = [];
  for (const [seat, ac, amount, st, origin] of acts ?? []) {
    if (String(ac).startsWith('rit')) continue;
    if (st !== street && ['preflop', 'flop', 'turn', 'river'].includes(st)) {
      street = st;
      stc = new Map();
      facing = null;
    }
    const amt = Number(amount) || 0;
    const invBefore = inv.get(seat) ?? 0;
    const top = Math.max(0, ...stc.values());
    out.push({
      seat,
      action: normAction(ac),
      amt,
      street: st,
      origin,
      invBefore,
      facing: FORCED.has(ac) ? null : facing,
    });
    if (ac === 'return') inv.set(seat, invBefore - amt);
    else if (FORCED.has(ac)) {
      inv.set(seat, invBefore + amt);
      if (ac !== 'ante' && ac !== 'bomb_ante') stc.set(seat, (stc.get(seat) ?? 0) + amt);
    } else if (ac === 'call') {
      inv.set(seat, invBefore + amt);
      stc.set(seat, (stc.get(seat) ?? 0) + amt);
    } else if (TO.has(ac)) {
      const s0 = stc.get(seat) ?? 0;
      const add = amt - s0 < 0 ? amt : amt - s0;
      if (add > top - s0 + 1e-9) facing = seat;
      inv.set(seat, invBefore + add);
      stc.set(seat, Math.max(s0, amt));
    }
  }
  return out;
}

/**
 * The street an option acts on, read from its name (omahaRiverBluff... -> river; vpipFloor..., ...Limp...
 * -> preflop; ...FacingBet..., ...Bluff... -> after the flop); null when the name does not say. The
 * receipt does not name the decision, so the guard takes the Horse decisions on those streets whose
 * live action is the receipt's `to`. When there are more of them than the receipt's count the
 * decision is ambiguous and is not valued here.
 */
export function streetHint(option) {
  const m = /(Preflop|Flop|Turn|River)/.exec(String(option));
  if (m) return [m[1].toLowerCase()];
  if (/^vpip|Limp|Aces/.test(String(option))) return ['preflop'];
  if (/FacingBet|BetPrior|Bluff/.test(String(option))) return ['flop', 'turn', 'river'];
  return null;
}

/**
 * KEPT receipts (lead-19 record19 2026-12-11): the people-measured facing-bet prices write a receipt where they KEPT the
 * incoming action that the old prior would have changed, as `<option>:<a>><a>` (before = after; a changed receipt
 * always reads before != after). Their price only calls or folds, so a kept call (or whole-stack call) means OFF folds.
 */
export const KEPT_CALL_OFF_FOLDS = new Set([
  'omahaFacingBetPriorIsPeopleMeasured',
  'omahaRiverFacingBetPriorIsPeopleMeasured',
]);

/**
 * One receipt hand -> the changed decisions it carries, each { street, from, to, value|null, why }.
 * hand: { id, bb, players: [{s, u, h}], acts, facts: [{u, inv, ret, ev}], receipt, decisions }
 */
export function changedDecisions(hand) {
  const rc = parseReceipt(hand.receipt);
  if (!rc) return [];
  const bb = Number(hand.bb);
  const horse = new Map((hand.players ?? []).map((p) => [p.s, p]));
  const facts = new Map((hand.facts ?? []).map((f) => [f.u, f]));
  const walked = walkActions(hand.acts);
  const hint = streetHint(rc.option);
  const all = walked.filter(
    (a) => horse.get(a.seat)?.h && a.origin === 'horse_policy' && a.action === rc.to
  );
  const onStreet = hint ? all.filter((a) => hint.includes(a.street)) : all;
  // a decision facing a bet: the guard judges changes against people, so it takes those facing a person's bet
  const vsPerson = onStreet.filter(
    (a) => a.facing === null || (horse.has(a.facing) && !horse.get(a.facing).h)
  );
  const cands = vsPerson.length >= Math.max(1, Number(hand.decisions) || 1) ? vsPerson : onStreet;
  const want = Math.max(1, Number(hand.decisions) || 1);
  const picked = cands.slice(0, want);
  const out = [];
  for (let i = 0; i < want; i++) {
    const a = picked[i];
    const base = {
      option: rc.option,
      from: rc.from,
      to: rc.to,
      change: `${rc.from}>${rc.to}`,
      ambiguous: cands.length !== want,
    };
    if (!a) {
      out.push({ ...base, street: null, value: null, why: 'decision not found in the hand' });
      continue;
    }
    if (base.ambiguous) {
      out.push({
        ...base,
        street: a.street,
        value: null,
        why: 'ambiguous: more matching Horse decisions than the receipt counts',
      });
      continue;
    }
    const f = facts.get(horse.get(a.seat)?.u);
    if (!f || !(bb > 0)) {
      out.push({ ...base, street: a.street, value: null, why: 'no ca_hand_facts row' });
      continue;
    }
    const realised = (Number(f.ret) - Number(f.inv) + a.invBefore) / bb;
    const adj = f.ev === null || f.ev === undefined ? realised : Number(f.ev) + a.invBefore / bb;
    const keptCall = rc.from === rc.to && rc.to !== 'fold' && KEPT_CALL_OFF_FOLDS.has(rc.option);
    if (keptCall)
      out.push({
        ...base,
        street: a.street,
        value: adj,
        realised,
        kept: true,
        why: 'kept: OFF folds: worth 0 from here',
      });
    else if (rc.from === 'fold' && rc.to !== 'fold')
      out.push({
        ...base,
        street: a.street,
        value: adj,
        realised,
        why: 'OFF folds: worth 0 from here',
      });
    else
      out.push({
        ...base,
        street: a.street,
        value: null,
        onSide: adj,
        why: `OFF ${rc.from} not known here (replay layer)`,
      });
  }
  return out;
}

/** People in the hand (non-Horse seats with an id). */
export const peopleOf = (hand) => (hand.players ?? []).filter((p) => !p.h && p.u).map((p) => p.u);

/** Group the receipt hands per option and judge each. hashKey(id) -> short key (never an id or a name). */
export function guardReport(hands, options, hashKey) {
  const byOpt = new Map(options.map((o) => [o.option, { ...o, hands: [] }]));
  for (const h of hands) {
    const rc = parseReceipt(h.receipt);
    if (rc && byOpt.has(rc.option)) byOpt.get(rc.option).hands.push(h);
  }
  const rows = [];
  for (const o of byOpt.values()) {
    const count = new Map();
    for (const h of o.hands)
      for (const u of new Set(peopleOf(h))) count.set(u, (count.get(u) ?? 0) + 1);
    const [top, topHands] = [...count.entries()].sort((a, b) => b[1] - a[1])[0] ?? [null, 0];
    const decs = o.hands.flatMap((h) =>
      changedDecisions(h).map((d) => ({ ...d, withTop: top !== null && peopleOf(h).includes(top) }))
    );
    const val = (sel) => meanSe(sel.filter((d) => d.value !== null).map((d) => d.value));
    const all = val(decs);
    const withoutTop = val(decs.filter((d) => !d.withTop));
    const topOnly = val(decs.filter((d) => d.withTop));
    const kinds = {};
    for (const d of decs) kinds[d.change] = (kinds[d.change] ?? 0) + 1;
    const valued = decs.filter((d) => d.value !== null).length;
    const onSide = meanSe(
      decs.filter((d) => d.value === null && d.onSide !== undefined).map((d) => d.onSide)
    );
    const verdict = optionVerdict({ all, withoutTop });
    const notValued = {};
    for (const d of decs)
      if (d.value === null) {
        const k = d.ambiguous ? `${d.change} ambiguous` : `${d.change} ${d.street ?? '?'}`;
        notValued[k] = (notValued[k] ?? 0) + 1;
      }
    // the replay layer locates every changed decision (so an ambiguous OFF-fold one is valued from the
    // live chips) and estimates a turn or river call the option removed (the live Horse folded)
    const replayUseful = decs.filter(
      (d) =>
        d.value === null &&
        ((d.ambiguous && d.from === 'fold') ||
          (!d.ambiguous &&
            d.to === 'fold' &&
            ['call', 'all_in'].includes(d.from) &&
            ['turn', 'river'].includes(d.street)))
    ).length;
    rows.push({
      option: o.option,
      onSince: o.on_at,
      hands: o.hands.length,
      changed: decs.length,
      valued,
      kinds,
      all,
      withoutTop,
      top: {
        key: top ? hashKey(top) : null,
        hands: topHands,
        share: o.hands.length ? topHands / o.hands.length : 0,
        ...topOnly,
      },
      unvaluedOnSide: onSide,
      ambiguous: decs.filter((d) => d.ambiguous).length,
      notValued,
      replayUseful,
      verdict,
      nearFlag: verdict === 'WATCH' || verdict === 'ROLLBACK-FLAG' || replayUseful > 0,
    });
  }
  return rows.sort(
    (a, b) => VERDICTS.indexOf(b.verdict) - VERDICTS.indexOf(a.verdict) || b.changed - a.changed
  );
}

const iso = (ms) => new Date(ms).toISOString();

/** One read-only SELECT: the options switched ON in the window and still on, and their receipt hands with people. */
export function buildGuardSql({ untilMs, days = GUARD_DAYS }) {
  if (!Number.isFinite(untilMs)) throw new Error('invalid until');
  if (!Number.isInteger(days) || days < 1 || days > 31) throw new Error('days must be 1..31');
  const u = iso(untilMs);
  return `WITH sw AS (
  SELECT a.option, max(a.changed_at) AS on_at
    FROM public.ca_horse_style_switch_audit a
    JOIN public.ca_horse_style_switch s ON s.option = a.option AND s.state = 'on'
   WHERE a.new_state = 'on' AND a.changed_at >= timestamptz '${u}' - interval '${days} days' AND a.changed_at < timestamptz '${u}'
   GROUP BY a.option
)
SELECT jsonb_build_object(
  'options', (SELECT coalesce(jsonb_agg(jsonb_build_object('option', sw.option, 'on_at', sw.on_at) ORDER BY sw.option), '[]'::jsonb) FROM sw),
  'hands', (SELECT coalesce(jsonb_agg(jsonb_build_object(
      'id', h.id, 'at', h.created_at, 'gv', h.game_variant, 'tournament', h.tournament_id IS NOT NULL, 'bb', h.big_blind,
      'receipt', r.receipt, 'decisions', r.decisions,
      'players', (SELECT jsonb_agg(jsonb_build_object('s', (p->>'seat')::int, 'u', p->>'userId', 'h', coalesce(pr.is_horse, false)))
                    FROM jsonb_array_elements(h.players) p
                    LEFT JOIN public.profiles pr ON pr.id = CASE WHEN p->>'userId' ~ '^[0-9a-f-]{36}$' THEN (p->>'userId')::uuid END),
      'acts', (SELECT jsonb_agg(jsonb_build_array((a->>'seat')::int, a->>'action', a->'amount', a->>'stage', a->>'origin') ORDER BY o)
                 FROM jsonb_array_elements(h.actions) WITH ORDINALITY x(a, o)),
      'facts', (SELECT jsonb_agg(jsonb_build_object('u', f.user_id, 'inv', f.invested, 'ret', f.returned, 'ev', f.ev_net_bb))
                  FROM public.ca_hand_facts f WHERE f.hand_id = h.id)) ORDER BY h.created_at), '[]'::jsonb)
    FROM sw
    JOIN public.ca_horse_hand_receipts r ON split_part(r.receipt, ':', 1) = sw.option
    JOIN public.hand_history h ON h.id = r.hand_id AND h.has_human
     AND h.created_at >= sw.on_at AND h.created_at < timestamptz '${u}')
) AS guard`;
}

const f1 = (x) =>
  x === null || x === undefined ? '-' : `${x >= 0 ? '+' : ''}${Number(x).toFixed(1)}`;
const ms = (s) =>
  s && s.n ? `${f1(s.mean)} +/- ${s.se === null ? '-' : s.se.toFixed(1)} bb (n ${s.n})` : 'n 0';
const chicago = (t) =>
  t
    ? new Date(t).toLocaleString('en-US', {
        timeZone: 'America/Chicago',
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
        second: '2-digit',
      })
    : '-';

/** Text report: one block per option, then the replay-layer results when given. */
export function formatGuardText(rows, { untilMs, days = GUARD_DAYS, replays = [] } = {}) {
  const out = [];
  out.push(
    `# Option guard: options switched ON in the ${days} days to ${chicago(untilMs)} Chicago and still on`
  );
  out.push('');
  out.push(
    `Rule: ROLLBACK-FLAG when the changed decisions are below zero by more than ${FLAG_SE} SE over >= ${MIN_N} (all people, or without the top person). It only reports; it never changes a switch.`
  );
  out.push('');
  out.push(
    '| Option | ON since (Chicago) | Hands | Changed (kind) | Valued here | All people | Without top person | Top person (share of hands) | Verdict | Not valued here |'
  );
  out.push('|---|---|---|---|---|---|---|---|---|---|');
  for (const r of rows) {
    const nv = Object.entries(r.notValued)
      .map(([k, v]) => `${k} ${v}`)
      .join(', ');
    out.push(
      `| ${r.option} | ${chicago(r.onSince)} | ${r.hands} | ${r.changed} (${Object.entries(r.kinds)
        .map(([k, v]) => `${k} ${v}`)
        .join(
          ', '
        )}) | ${r.valued} | ${ms(r.all)} | ${ms(r.withoutTop)} | ${r.top.key ?? '-'} ${Math.round(100 * r.top.share)}%: ${ms(r.top)} | ${r.verdict}${r.replayUseful ? ` (replay can value ${r.replayUseful} more)` : ''} | ${nv || '-'} |`
    );
  }
  out.push('');
  out.push(
    'Valued here = changed decisions whose OFF action is a fold (worth 0 from there), valued by the live chips from the decision on. Not valued here: the OFF action is a check, call or raise whose worth only a replay with an OFF-line estimate can give; NOT JUDGED means none could be valued.'
  );
  if (replays.length) {
    out.push('');
    out.push('## Replay layer');
    for (const rp of replays) {
      const p = rp.people ?? {};
      const w = rp.people_without_top ?? {};
      const v = [
        verdictOf({ n: p.valued, mean: p.mean, se: p.se }),
        verdictOf({ n: w.valued, mean: w.mean, se: w.se }),
      ].sort((a, b) => VERDICTS.indexOf(b) - VERDICTS.indexOf(a))[0];
      out.push(
        `- ${rp.option} since ${chicago(rp.since)}: changed vs people ${p.changed} (added ${p.added}, removed ${p.removed}); valued ${p.valued} (realised ${p.realised}, estimated ${p.estimated}): ${f1(p.mean)} +/- ${p.se === null || p.se === undefined ? '-' : Number(p.se).toFixed(1)} bb from the changed decision on; without the top person ${w.valued ?? 0} valued ${f1(w.mean)}; top person share ${Math.round(100 * (rp.top_share ?? 0))}%. Verdict ${v}.`
      );
      for (const [gv, l] of Object.entries(rp.legacy_tripwire_method_A_top_person ?? {})) {
        out.push(
          `  - legacy tripwire figure (${gv}, top person; comparison only, not the verdict): ${l.added_calls} added turn/river calls, ${f1(l.mean)} +/- ${l.se === null ? '-' : Number(l.se).toFixed(1)}`
        );
      }
    }
  }
  return out.join('\n');
}
