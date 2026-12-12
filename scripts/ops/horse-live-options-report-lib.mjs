/**
 * Weekly all-live-options report (read-only, pure). For EVERY Horse option ON now: the decisions it changed on real
 * hands, their chips from the changed decision on (ON minus OFF, option guard v2 valuation), against people and
 * against Horses, with and without the top person, the trend against the period before, and a verdict by the lane
 * rule. One page, ranked worst first.
 *
 * Why (docs/horse-root-causes.d/an-option-switched-on-by-a-past-grade-was-never-re-measured.md): an option switched
 * on by a grade was never measured again on fresh hands; the guard looked only at options switched ON in the last 14
 * days, and only at changes whose OFF action is a fold.
 *
 * Two layers, and the report says which judged each option:
 *  - RECORDS: the engine's per-hand option records, last 7 and 28 days and the period before each.
 *    Only the options in the engine's per-hand record registry write one.
 *  - REPLAY: horse-live-options-replay.sh. One replay of every decision with production as it is finds where each
 *    option acted; those decisions are replayed with the option off. It covers the options with no per-hand record,
 *    names the changed decision exactly, and knows the OFF action and its size.
 * The verdict is the worse of the layers that could value something. An option neither layer could value is NOT
 * JUDGEABLE and the page says why in plain words.
 * It never changes a switch or a decision. docs/ops/horse-live-options-report.md
 */
import { readFileSync } from 'node:fs';
import { parseReceipt } from './horse-option-guard-lib.mjs';
import { VERDICTS_V2, chicago, combineLayers, guardReportV2, msV, rankVerdict, worse } from './horse-option-guard-v2-lib.mjs';

const DAY = 86_400_000;
export const PERIODS = Object.freeze([7, 28]);

/** The options that keep a per-hand record (read from the engine's registry source). */
export function receiptRegistry(sourceText) {
  const m = /export const HAND_OPTION_RECEIPT_OPTIONS = \[([\s\S]*?)\] as const;/.exec(String(sourceText ?? ''));
  if (!m) return new Set();
  return new Set([...m[1].matchAll(/'([A-Za-z0-9]+)'/g)].map((x) => x[1]));
}
export function readReceiptRegistry(root) {
  try {
    return receiptRegistry(readFileSync(`${root}/server/src/engine/HorseHandOptionReceipts.ts`, 'utf8'));
  } catch {
    return new Set();
  }
}

/** The difference of two period means: { delta, se, label } (label: better / worse beyond 2 SE, else steady). */
export function trendOf(now, prev) {
  if (!now?.n || !prev?.n || now.mean === null || prev.mean === null) return { delta: null, se: null, label: 'n/a' };
  const se = Math.sqrt((now.se ?? 0) ** 2 + (prev.se ?? 0) ** 2) || null;
  const delta = now.mean - prev.mean;
  const label = se && Math.abs(delta) > 2 * se ? (delta > 0 ? 'better' : 'worse') : 'steady';
  return { delta, se, label };
}

/**
 * Every ON option. bundle: { options (all ON), hands (record hands, last 56 days) }, ctx: pricing context, registry:
 * options with a per-hand record, replay: readReplayRoot output with `row` set where hands were valued (or {}).
 */
export function liveOptionsReport({ bundle, ctx, untilMs, hashKey, registry, replay = {} }) {
  const per = {};
  for (const days of PERIODS)
    for (const [label, a, b] of [
      ['now', untilMs - days * DAY, untilMs],
      ['prev', untilMs - 2 * days * DAY, untilMs - days * DAY],
    ]) {
      const hs = bundle.hands.filter((h) => {
        const t = Date.parse(h.at);
        return t >= a && t < b;
      });
      for (const r of guardReportV2(hs, bundle.options, ctx, hashKey)) {
        per[r.option] ??= {};
        per[r.option][`${label}${days}`] = r;
      }
    }
  const rows = bundle.options.map((o) => {
    const p = per[o.option] ?? {};
    const r7 = p.now7 ?? null;
    const r28 = p.now28 ?? null;
    const rp = replay[o.option] ?? null;
    // records: the worse of the two periods that could value something
    const judged = (r) => !!r && r.verdict !== 'NOT JUDGEABLE';
    const rec = judged(r28) || !judged(r7) ? r28 : r7;
    const c = combineLayers(rec, rp);
    let verdict = c.verdict;
    if (judged(r7) && c.basis !== 'none') verdict = worse(verdict, r7.verdict);
    const hasRecord = registry.has(o.option);
    return {
      option: o.option,
      onSince: o.on_at,
      hasRecord,
      d7: summarise(r7),
      d28: summarise(r28),
      trend7: trendOf(r7?.people.all, p.prev7?.people.all),
      trend28: trendOf(r28?.people.all, p.prev28?.people.all),
      replay: rp
        ? { status: rp.status, nodes: rp.nodes ?? 0, changed: rp.changed ?? 0, neither: rp.neither ?? 0, ...(rp.row ? summarise(rp.row) : {}), valuedRow: !!rp.row, liveCheck: rp.liveCheck ?? null }
        : null,
      verdict,
      basis: c.basis,
      why:
        c.why !== null
          ? `${hasRecord ? '' : 'keeps no per-hand record; '}${c.why}`
          : verdict === 'ROLLBACK-CANDIDATE' || verdict === 'WATCH'
            ? [
                rec?.verdict === 'ROLLBACK-CANDIDATE' ? `records: ${rec.note}` : null,
                rp?.row?.verdict === 'ROLLBACK-CANDIDATE' ? `replay: ${rp.row.note}` : null,
                r7?.verdict === 'ROLLBACK-CANDIDATE' && r7 !== rec ? `records 7 d: ${r7.note}` : null,
                ...[['records', rec], ['replay', rp?.row]]
                  .filter(([, x]) => x && x.onCompare && x.onCompare.estimated.n)
                  .map(([w, x]) => `${w}: ON as estimated ${msV(x.onCompare.estimated)}, ON as it really went ${msV(x.onCompare.realised)}`),
              ].filter(Boolean).join(' / ') || null
            : null,
      nearZ: Math.min(r7?.nearZ ?? 99, r28?.nearZ ?? 99, rp?.row?.nearZ ?? 99),
    };
  });
  return rows.sort(
    (a, b) =>
      rankVerdict(b.verdict) - rankVerdict(a.verdict) ||
      a.nearZ - b.nearZ ||
      (b.d28?.changed ?? 0) + (b.replay?.changed ?? 0) - ((a.d28?.changed ?? 0) + (a.replay?.changed ?? 0)) ||
      a.option.localeCompare(b.option)
  );
}

function summarise(r) {
  if (!r) return { changed: 0, valued: 0, people: { n: 0 }, withoutTop: { n: 0 }, horses: { n: 0 }, top: null, verdict: 'NOT JUDGEABLE' };
  return {
    changed: r.changed,
    valued: r.valued,
    kinds: r.kinds,
    people: r.people.all,
    withoutTop: r.people.withoutTop,
    top: { key: r.people.top.key, share: r.people.top.share, n: r.people.top.n, mean: r.people.top.mean, se: r.people.top.se },
    horses: r.horses,
    reasons: r.reasons,
    verdict: r.verdict,
    onCompare: r.onCompare ?? null,
    spotCalibration: r.spotCalibration ?? null,
    note: r.note ?? null,
  };
}

const tr = (t) => (t.delta === null ? 'n/a' : `${t.delta >= 0 ? '+' : ''}${t.delta.toFixed(1)} (${t.label})`);
const cell = (s) => (s && s.changed ? `${s.changed}/${s.valued}: ${msV(s.people)}` : '-');
const replayCell = (r) =>
  !r || !r.status
    ? 'not run'
    : !r.status.replayed
      ? 'not replayed'
      : `acted ${r.status.actedNodes}; ${r.changed}/${r.valued ?? 0}: ${msV(r.people)}; without top ${msV(r.withoutTop)}`;

/** How each option was judged, counted: { records, replay, both, notJudgeable: { changedNothing, notValued, noActedReceipt, other } }. */
export function basisCounts(rows) {
  const c = { records: 0, replay: 0, both: 0, notJudgeable: 0, changedNothing: 0, noActedReceipt: 0, notValued: 0 };
  for (const r of rows) {
    if (r.basis === 'records') c.records++;
    else if (r.basis === 'replay') c.replay++;
    else if (r.basis === 'records + replay') c.both++;
    else {
      c.notJudgeable++;
      const st = r.replay?.status;
      if (st && !st.replayed && /no acted receipt/.test(st.why)) c.noActedReceipt++;
      else if (!(r.d28.changed > 0) && (!st || !st.replayed || !r.replay.changed)) c.changedNothing++;
      else c.notValued++;
    }
  }
  return c;
}

/** The one-page summary, worst first. */
export function formatLiveOptionsSummary(rows, { untilMs, replaySinceMs = null, record = null }) {
  const count = {};
  for (const r of rows) count[r.verdict] = (count[r.verdict] ?? 0) + 1;
  const b = basisCounts(rows);
  const out = [];
  out.push(`# Weekly report: every Horse option ON now (${rows.length}), to ${chicago(untilMs)} Chicago`);
  out.push('');
  out.push(`Verdicts: ${VERDICTS_V2.slice().reverse().map((v) => `${v} ${count[v] ?? 0}`).join(', ')}.`);
  out.push('');
  out.push(
    `Judged by per-hand records only: ${b.records}. By replay only: ${b.replay}. By both: ${b.both}. Not judgeable: ${b.notJudgeable} (changed no decision against people in the window: ${b.changedNothing}; changed decisions but none could be valued: ${b.notValued}; declares no acted receipt, so the replay cannot find where it acts: ${b.noActedReceipt}).`
  );
  out.push('');
  out.push(
    `Values: the Horse's chips from the changed decision on, ON minus OFF, in big blinds per changed decision against people; both arms are valued by the same estimator against that opponent's own shown hands in the same game (when the replaced action is a fold, the played arm is its realised result against 0), and a line type the estimator does not reproduce on known ground is not used (calibration table below). Cells are changed/valued: mean +/- SE (n). Rule: ROLLBACK-CANDIDATE at 2 SE below zero over >= 30 valued decisions, all people or without the top person; WATCH at 1 SE over >= 30, or 2 SE on fewer. Records: last 7 and 28 days. Replay: hands since ${replaySinceMs ? chicago(replaySinceMs) : 'the start of the replay window'} (or the option's switch ON, when later). Report only: no switch is changed.`
  );
  out.push('');
  out.push(`Bet-read record read by the replay: ${record ? record.text : 'no replay was read'}.`);
  out.push('');
  out.push('| # | Option | Verdict | Judged by | Records 7 d | Records 28 d | 28 d without top person | Replay | Top person share | Vs Horses (28 d records; replay) | Trend 7 d / 28 d | Not judgeable because |');
  out.push('|---|---|---|---|---|---|---|---|---|---|---|---|');
  rows.forEach((r, i) => {
    const lead = r.replay?.valuedRow && (r.replay.people?.n ?? 0) >= (r.d28.people?.n ?? 0) ? r.replay : r.d28;
    out.push(
      `| ${i + 1} | ${r.option} | ${r.verdict} | ${r.basis} | ${cell(r.d7)} | ${cell(r.d28)} | ${r.d28.changed ? msV(r.d28.withoutTop) : '-'} | ${replayCell(r.replay)} | ${lead?.top?.key ? `${Math.round(100 * lead.top.share)}%` : '-'} | ${r.d28.changed ? msV(r.d28.horses) : '-'}; ${r.replay?.valuedRow ? msV(r.replay.horses) : '-'} | ${tr(r.trend7)} / ${tr(r.trend28)} | ${r.why ?? '-'} |`
    );
  });
  return out.join('\n');
}

/** Options whose records are recent enough to be in the report window (for the docs and tests). */
export const optionsOfHands = (hands) => new Set(hands.map((h) => parseReceipt(h.receipt)?.option).filter(Boolean));
