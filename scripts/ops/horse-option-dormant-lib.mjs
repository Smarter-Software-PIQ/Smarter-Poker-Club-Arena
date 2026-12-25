/**
 * ON Horse options that have not acted (READ-ONLY; PLO lead-24 worker dead24, 2026-12-21).
 *
 * WHY. omahaRiverBluffIsPricedOnRangeAdvantage was ON from Nov 27 and changed no decision from Dec 3 4:22 PM, when
 * omahaRiverBluffIsPricedOnPeopleFolds went ON and took the same heads-up river check first. For 18 days nothing said
 * so: the switch count read "78 on" and no report asked, option by option, whether an ON option still acts.
 * Root cause: docs/horse-root-causes.d/an-option-can-be-on-and-do-nothing.md.
 *
 * WHAT. For every option ON in production (ca_horse_style_switch): when it went on, the last day any of its acted
 * receipts fired (horse_brain_telemetry, every hand; the receipts are scripts/ops/horse-option-acted-receipts.json
 * plus its fragments, keys owned by this option alone), how many times in the window, and how many hands with a
 * person carried its per-hand receipt in the window (ca_horse_hand_receipts; only the options that record per hand).
 * Verdict:
 *   ACTIVE            acted at least once a day on average in the window
 *   RARE              acted in the window, less than once a day
 *   PRE-EMPTED by X   did not act in the window, and an ON option X is declared to pre-empt it
 *                     (docs/horse-option-preemption.json `preemptions`)
 *   NOT ACTED         did not act in the window and nothing declared explains it: a replay ON vs OFF tells a rare
 *                     spot, a game with no traffic and a dead option apart (docs/ops/horse-option-dormant.md)
 *   RECEIPT MISSING   the option declares no acted receipt of its own: the report cannot see it act (reason shown)
 * Exit (ops-report-exit-codes.mjs): 0 every ON option with a receipt acted in the window; 10 one or more PRE-EMPTED or
 * NOT ACTED; 12 a read failed (the report says which); 64 bad arguments; 70 no report.
 */
export const DEFAULT_DAYS = 14;
export const LOOKBACK_DAYS = 120;
const DAY = 86_400_000;
/** An option that acted in the window but not in its last QUIET_DAYS days is named (it may have stopped). */
export const QUIET_DAYS = 4;
const quietDays = (lastDay, untilMs) =>
  lastDay ? Math.floor((untilMs - Date.parse(`${lastDay}T00:00:00Z`)) / DAY) - 1 : 0;

const lit = (s) => `'${String(s).replace(/'/g, "''")}'`;
const likeLit = (p) =>
  lit(String(p).replace(/\\/g, '\\\\').replace(/_/g, '\\_').replace(/%/g, '\\%') + '%');

/** The ON options and when each last went on. */
export const ON_OPTIONS_SQL = `SELECT s.option, (SELECT max(a.changed_at) FROM public.ca_horse_style_switch_audit a
  WHERE a.option = s.option AND a.new_state = 'on') AS on_at FROM public.ca_horse_style_switch s WHERE s.state = 'on' ORDER BY s.option`;

/**
 * Each option's acted receipts (keys and prefixes) plus its activity receipts (docs/horse-option-activity-receipts.json:
 * receipts that show an option acting whose acted receipts do not), and, of its keys, those another option also lists
 * (`shared`): a shared key counts for both, and the row says when only shared keys fired.
 */
export const ACTIVITY_RECEIPTS_FILE = 'docs/horse-option-activity-receipts.json';
export function ownReceipts(actedTable, options, activity = {}) {
  const owners = new Map();
  for (const [o, x] of Object.entries(actedTable))
    for (const k of x?.keys ?? []) owners.set(k, [...(owners.get(k) ?? []), o]);
  const out = {};
  for (const o of options) {
    const x = actedTable[o];
    const extra = activity?.[o]?.keys ?? [];
    const keys = [...new Set([...(x?.keys ?? []), ...extra])];
    out[o] = {
      keys,
      activity: [...extra],
      prefixes: [...(x?.prefixes ?? [])],
      shared: keys.filter((k) => (owners.get(k) ?? []).length > 1),
      source: x?.source ?? 'unregistered',
      reason: x?.reason ?? null,
    };
  }
  return out;
}

/** One read of the telemetry: per receipt feature, the last day it fired (lookback) and its fires in the window. */
export function telemetrySql(receipts, { untilMs, days }) {
  const keys = [...new Set(Object.values(receipts).flatMap((r) => r.keys))].sort();
  const prefixes = [...new Set(Object.values(receipts).flatMap((r) => r.prefixes))].sort();
  if (!keys.length && !prefixes.length) return null;
  const until = new Date(untilMs).toISOString().slice(0, 10);
  const from = new Date(untilMs - days * DAY).toISOString().slice(0, 10);
  const look = new Date(untilMs - LOOKBACK_DAYS * DAY).toISOString().slice(0, 10);
  const match = [
    ...(keys.length ? [`feature IN (${keys.map(lit).join(', ')})`] : []),
    ...prefixes.map((p) => `feature LIKE ${likeLit(p)} ESCAPE '\\'`),
  ].join(' OR ');
  return `SELECT feature, max(day) FILTER (WHERE fires > 0)::text AS last_day,
  coalesce(sum(fires) FILTER (WHERE day >= date '${from}' AND day < date '${until}'), 0)::bigint AS n_window
  FROM public.horse_brain_telemetry WHERE day >= date '${look}' AND day < date '${until}' AND (${match}) GROUP BY feature ORDER BY feature`;
}

/** Hands with a person that carried an option's per-hand receipt, in the window and the last one (lookback). */
export function personReceiptsSql({ untilMs, days }) {
  const until = new Date(untilMs).toISOString();
  const from = new Date(untilMs - days * DAY).toISOString();
  const look = new Date(untilMs - LOOKBACK_DAYS * DAY).toISOString();
  return `SELECT split_part(r.receipt, ':', 1) AS option, count(DISTINCT r.hand_id) FILTER (WHERE h.created_at >= timestamptz '${from}')::bigint AS n_window,
  max(h.created_at) AS last_at FROM public.ca_horse_hand_receipts r JOIN public.hand_history h ON h.id = r.hand_id
  WHERE h.created_at >= timestamptz '${look}' AND h.created_at < timestamptz '${until}' GROUP BY 1 ORDER BY 1`;
}

const matches = (feature, r) =>
  r.keys.includes(feature) || r.prefixes.some((p) => feature.startsWith(p));

/**
 * The table. bundle: { options: [{ option, on_at }], telemetry: [{ feature, last_day, n_window }] | null (not read),
 * person: [{ option, n_window, last_at }] | null, perHandOptions: [option] (options that record per hand) }.
 * receipts: ownReceipts(...); preemption: the parsed record or null.
 */
export function dormantReport({ bundle, receipts, preemption, days = DEFAULT_DAYS, untilMs }) {
  const on = new Map(bundle.options.map((o) => [o.option, o]));
  const rows = [];
  for (const { option, on_at: onAt } of bundle.options) {
    const r = receipts[option] ?? {
      keys: [],
      prefixes: [],
      shared: [],
      source: 'unregistered',
      reason: null,
    };
    const tele = bundle.telemetry ? bundle.telemetry.filter((t) => matches(t.feature, r)) : null;
    const nWindow = tele ? tele.reduce((a, t) => a + Number(t.n_window ?? 0), 0) : null;
    const nOwn = tele
      ? tele
          .filter((t) => !r.shared.includes(t.feature))
          .reduce((a, t) => a + Number(t.n_window ?? 0), 0)
      : null;
    const lastDay = tele
      ? (tele
          .map((t) => t.last_day)
          .filter(Boolean)
          .sort()
          .at(-1) ?? null)
      : null;
    const perHand = (bundle.perHandOptions ?? []).includes(option);
    const p = bundle.person ? bundle.person.find((x) => x.option === option) : null;
    const person = !perHand ? null : bundle.person ? Number(p?.n_window ?? 0) : undefined;
    const row = {
      option,
      onAt: onAt ?? null,
      lastActed: lastDay,
      nWindow,
      person,
      personLastAt: p?.last_at ?? null,
      verdict: '',
      reason: '',
    };
    if (!r.keys.length && !r.prefixes.length) {
      row.verdict = 'RECEIPT MISSING';
      row.reason =
        r.reason ?? `no acted receipt is declared for it (acted-receipt source: ${r.source})`;
    } else if (nWindow === null) {
      row.verdict = 'UNREAD';
      row.reason = 'the telemetry could not be read';
    } else if (nWindow > 0) {
      row.verdict = nWindow >= days ? 'ACTIVE' : 'RARE';
      row.reason = [
        nWindow >= days ? '' : `${nWindow} in ${days} days`,
        nOwn === 0
          ? `only receipts it shares with another option fired (${r.shared.join(', ')})`
          : '',
        quietDays(lastDay, untilMs) >= QUIET_DAYS
          ? `nothing since ${lastDay} (${quietDays(lastDay, untilMs)} days)`
          : '',
      ]
        .filter(Boolean)
        .join('; ');
    } else {
      const by = (preemption?.preemptions ?? []).filter(
        (e) => e.then === option && on.has(e.first)
      );
      if (by.length) {
        row.verdict = `PRE-EMPTED by ${by.map((e) => e.first).join(', ')}`;
        row.reason = by.map((e) => `${e.first} acts first on: ${e.spot}`).join('; ');
      } else {
        row.verdict = 'NOT ACTED';
        row.reason = `no acted receipt in ${days} days${lastDay ? ` (last ${lastDay})` : ` (none in ${LOOKBACK_DAYS} days)`} and no declared pre-emption: replay it ON vs OFF to tell a rare spot, no traffic or a dead option apart`;
      }
    }
    rows.push(row);
  }
  const rank = (v) =>
    v.startsWith('PRE-EMPTED')
      ? 0
      : v === 'NOT ACTED'
        ? 1
        : v === 'UNREAD'
          ? 2
          : v === 'RECEIPT MISSING'
            ? 3
            : v === 'RARE'
              ? 4
              : 5;
  rows.sort((a, b) => rank(a.verdict) - rank(b.verdict) || (a.option < b.option ? -1 : 1));
  const counts = {};
  for (const x of rows) {
    const k = x.verdict.startsWith('PRE-EMPTED') ? 'PRE-EMPTED' : x.verdict;
    counts[k] = (counts[k] ?? 0) + 1;
  }
  const flags = rows.some((x) => x.verdict.startsWith('PRE-EMPTED') || x.verdict === 'NOT ACTED');
  const incomplete = bundle.telemetry === null || bundle.person === null;
  return { untilMs, days, rows, counts, flags, incomplete };
}

const ct = (t) =>
  t
    ? new Date(t).toLocaleString('en-US', {
        timeZone: 'America/Chicago',
        month: 'short',
        day: '2-digit',
        hour: 'numeric',
        minute: '2-digit',
      })
    : '-';

/** The page: counts by verdict, then every option worst first. */
export function formatDormantReport(rep) {
  const lines = [
    `ON HORSE OPTIONS THAT HAVE NOT ACTED (window ${rep.days} days to ${new Date(rep.untilMs).toISOString().slice(0, 10)}; ${rep.rows.length} ON)`,
    `  ${Object.entries(rep.counts)
      .map(([k, v]) => `${k} ${v}`)
      .join(', ')}`,
    '  option | on since (Central) | acted last | in window | with a person | verdict | why',
  ];
  for (const r of rep.rows)
    lines.push(
      `  ${r.option} | ${ct(r.onAt)} | ${r.lastActed ?? '-'} | ${r.nWindow ?? '?'} | ${r.person === null ? 'not recorded per hand' : r.person === undefined ? '?' : r.person} | ${r.verdict}${r.reason ? ` | ${r.reason}` : ''}`
    );
  if (rep.incomplete)
    lines.push(
      '  INCOMPLETE: a read failed (see stderr); the verdicts above that depend on it say UNREAD or ?'
    );
  return lines.join('\n');
}
