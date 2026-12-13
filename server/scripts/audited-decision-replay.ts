/**
 * Scores a counterfactual replay of Horse decisions against the audits' own verdicts, joined BY DECISION NODE
 * (src/benchmark/AuditedDecisionReplay.ts explains the node, the two audit formats and the outcomes).
 *
 * Run from server/ (local evidence files only; nothing is read from a database):
 *   npx tsx scripts/audited-decision-replay.ts \
 *     [--audit2 <PLO5-...-DECISIONS.csv> --audit2-hands <audit2 hands.jsonl>] \
 *     [--woowoo <decision-audit/decisions-full.csv> --woowoo-findings <spec/decision-to-finding.csv>] \
 *     [--plo6 <PLO6 audit decisions.csv> --plo6-meta <its meta.jsonl> --plo6-hands <its hands.jsonl>] \
 *     [--placed <nodes.jsonl>] \
 *     (--replay <replay.jsonl> [--base off] [--json <report.json>] [--line <arm>]
 *        [--allow-unchanged <arm>[,<arm>]] [--row <arm> --set <set name> [--scorer-commit <sha>]]
 *        [--equal-within-tol [--equal-line <arm>]]
 *        [--row-equal <arm> --set <set name> --option <option> --ruling <YYYY-MM-DD>
 *           --audit-record <docs/audits/... path> --receipt <out.json> [--scorer-commit <sha>]]
 *        [--verify-equal-receipt <committed receipt.json>]
 *      | --emit-nodes <nodes.jsonl>)
 *
 * --placed reads audited decisions already placed at their node (scripts/hvh48-audit-nodes.py writes them for the
 * HVH48 audits; one JSON line each, see placedDecisions), scored verdict-only.
 * --emit-nodes writes the audited nodes ({hand, seat, street, k, source, recorded, verdict}) for a replay harness
 * to re-decide; the harness writes one JSON line per node: {hand, seat, street, k, arms: {off: {action, amount,
 * legal, refusal, receipts}, <arm>: {...}}}. --line prints the authority-file replay line for one arm.
 * --plo6 reads the PLO6 audit set (HVH48 auditor C: decisions.csv, meta.jsonl, hands.jsonl; plo6Decisions has
 * the layout and the verdict mapping); it is scored verdict-only, reads no card, and its emitted nodes also carry
 * the audit's decision id and the action's index in the hand's actions array (id, actionIndex) for the harness.
 * A replay line {hand, seat, street, k, refused: <reason>} with no arms is a node the harness refused (bounty figures
 * missing): counted per reason, never scored. Exit 1 when an audit2 or plo6 row cannot be placed at a node, a replay
 * node repeats, or a node is both refused and replayed. A base arm that does not
 * reproduce the recorded action is counted and listed (never matched to a neighbour).
 *
 * THE REPLAY MUST BE THE ARMS IT NAMES (2026-11-19). The harness declares the option-switch set it handed the brain,
 * per arm on one line {"meta": {"arms": {"<arm>": {"options": {"<option>": "on" | "off"}, "sanitized": {...}}}}}
 * or per row as arms.<arm>.options. Exit 2, with the reason and NO score, when
 *   - a declared set is refused by today's option registry (a journaled option that is off-only or unregistered
 *     today makes the whole set invalid: nothing is switched and the arm is inert),
 *   - an arm is identical to the base arm on every compared row and was not declared so (--allow-unchanged), or
 *   - --row is asked from arms whose option set is not declared.
 * --row prints the machine-read Replay row(s) of the option's authority file (docs/horse-option-authority.d/README.md)
 * for one arm; the scorer commit is read from git (the last commit of the three scorer files, which must be clean)
 * unless --scorer-commit names it.
 * --equal-within-tol (2026-12-11, proposal, off by default) scores the equal class (scoreReplay ScoreOptions): a change
 * away from an audited-CORRECT action to one the node's own prices put within its tolerance of the best priced action
 * is counted equal, not newly wrong. Such a report prints the equal counts and --equal-line <arm>; it refuses --line
 * and --row (no two-count authority line or row is written from it). Without the flag every output is unchanged.
 * --row-equal (2026-12-13, the three-count row of the replay law's rule 5) is the ONE path that writes an authority
 * row with the equal class: on a single --placed set it scores both readings itself, writes the equal-class receipt
 * to --receipt (commit it as docs/horse-option-equal-class.d/<option>.<slug>.json) and prints the two-count row and
 * the three-count row, to be copied together. It is refused with --equal-within-tol, --row or --line, on any other
 * source, on a set without prices, when no decision is equal, and when the arms' option sets are not declared.
 * --verify-equal-receipt rebuilds a committed receipt from --placed and --replay and exits 1 unless it reproduces
 * byte for byte (the independent reviewer's check; the frozen sets are not in the repository).
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  equalClassLine,
  audit2Decisions,
  parseReplayBarRows,
  harnessRefusals,
  nodeKey,
  parseReplayFile,
  placedDecisions,
  plo6Decisions,
  replayBarLine,
  replayBarRows,
  replayRefusals,
  replayValidity,
  scoreReplay,
  wooWooDecisions,
  type AdapterResult,
  type AuditSource,
  type AuditedDecision,
} from '../src/benchmark/AuditedDecisionReplay.js';
import {
  buildEqualClassRows,
  verifyEqualClassReceipt,
} from '../src/benchmark/EqualClassReplayRow.js';

const args = process.argv.slice(2);
const opt = (name: string): string | undefined => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const read = (p: string) => readFileSync(p, 'utf8');
const list = (name: string): string[] =>
  (opt(name) ?? '')
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);

/** The commit the scorer ran at: the last commit of its three files, refused when any has uncommitted changes. */
function scorerCommit(): string {
  const given = opt('scorer-commit');
  if (given) return given;
  const server = join(dirname(fileURLToPath(import.meta.url)), '..');
  const files = [
    'scripts/audited-decision-replay.ts',
    'src/benchmark/AuditedDecisionReplay.ts',
    'src/benchmark/EqualClassReplayRow.ts',
  ];
  const git = (...a: string[]) => execFileSync('git', a, { cwd: server, encoding: 'utf8' }).trim();
  if (git('status', '--porcelain', '--', ...files))
    throw new Error(
      '--row: the scorer files have uncommitted changes, so no commit names this scorer (commit them or pass --scorer-commit)'
    );
  return git('log', '-1', '--format=%H', '--', ...files).slice(0, 11);
}

const audits: { source: AuditSource; decisions: AuditedDecision[] }[] = [];
let problems = 0;
const take = (source: AuditSource, r: AdapterResult) => {
  audits.push({ source, decisions: r.decisions });
  console.log(
    `${source}: ${r.decisions.length} audited decisions placed at a node, ${r.unplaced.length} not placed${r.ambiguous ? `, ${r.ambiguous} placed ambiguously (first in order)` : ''}`
  );
  for (const u of r.unplaced.slice(0, 20))
    console.log(
      `  not placed: row ${u.row}${source === 'plo6' ? ` decision ${u.name}` : ''} hand ${u.hand} ${u.street}: ${u.reason}`
    );
  if (r.unplaced.length && source !== 'woowoo') problems++;
};
const a2 = opt('audit2');
if (a2) {
  const hands = opt('audit2-hands');
  if (!hands) throw new Error('--audit2 needs --audit2-hands');
  take('audit2', audit2Decisions(read(a2), read(hands)));
}
const ww = opt('woowoo');
if (ww) {
  const f = opt('woowoo-findings');
  if (!f) throw new Error('--woowoo needs --woowoo-findings');
  take('woowoo', wooWooDecisions(read(ww), read(f)));
}
const p6 = opt('plo6');
if (p6) {
  const metaFile = opt('plo6-meta');
  const hands = opt('plo6-hands');
  if (!metaFile || !hands) throw new Error('--plo6 needs --plo6-meta and --plo6-hands');
  take('plo6', plo6Decisions(read(p6), read(metaFile), read(hands)));
}
const pl = opt('placed');
if (pl) take('placed', placedDecisions(read(pl)));
if (audits.length === 0) throw new Error('give --audit2, --woowoo, --plo6 and/or --placed');

const emit = opt('emit-nodes');
if (emit) {
  const lines = audits.flatMap((a) =>
    a.decisions.map((d) =>
      JSON.stringify({
        ...d.node,
        ...(d.at ?? {}),
        key: nodeKey(d.node),
        source: d.source,
        recorded: d.recorded,
        verdict: d.verdict,
      })
    )
  );
  writeFileSync(emit, lines.join('\n') + '\n');
  console.log(`wrote ${lines.length} nodes to ${emit}`);
} else {
  const rp = opt('replay');
  if (!rp) throw new Error('give --replay <replay.jsonl> or --emit-nodes <out>');
  const base = opt('base') ?? 'off';
  const rowArm = opt('row');
  const equalOn = args.includes('--equal-within-tol');
  if (equalOn && (rowArm || opt('line'))) {
    console.error(
      'REFUSED: --equal-within-tol leaves the equal moves out of newlyWrong; --line and --row (the two-count authority output) are written only without it. The three-count row has its own path: --row-equal.'
    );
    process.exit(2);
  }
  const rowEqualArm = opt('row-equal');
  const verifyReceipt = opt('verify-equal-receipt');
  if (rowEqualArm || verifyReceipt) {
    const why =
      equalOn || rowArm || opt('line')
        ? 'it scores both readings itself; give it without --equal-within-tol, --row and --line'
        : audits.length !== 1 || audits[0].source !== 'placed' || !pl
          ? 'it reads one --placed set and nothing else (only a placed set carries the audit prices)'
          : rowEqualArm && verifyReceipt
            ? '--row-equal writes a receipt, --verify-equal-receipt checks one: one at a time'
            : '';
    if (why) {
      console.error(`REFUSED: ${rowEqualArm ? '--row-equal' : '--verify-equal-receipt'}: ${why}.`);
      process.exit(2);
    }
  }
  const replayText = read(rp);
  const file = parseReplayFile(replayText);
  const validity = replayValidity(file, base);
  for (const v of validity) {
    const set =
      v.rowsWithOptions === 0
        ? 'option set NOT DECLARED (off-only / unregistered check not made)'
        : `option set declared on ${v.rowsWithOptions} of ${v.rows} rows, ${v.invalidRows} refused by today's registry`;
    const versus = v.isBase
      ? 'base arm'
      : `on vs base: ${v.switchedOn.join(', ') || '(none named)'}${v.switchedOff.length ? `; off vs base: ${v.switchedOff.join(', ')}` : ''}; differs from base on ${v.differingRows} of ${v.comparedRows} rows`;
    const sanitized = Object.entries(v.sanitized)
      .map(([k, n]) => `${k} x${n}`)
      .join(', ');
    console.log(
      `arm ${v.arm}: ${v.rows} rows; ${set}; ${versus}${sanitized ? `; sanitized by the harness: ${sanitized}` : ''}`
    );
  }
  const refusals = replayRefusals(validity, {
    allowUnchanged: list('allow-unchanged'),
    requireOptionsFor: rowArm ? [base, rowArm] : rowEqualArm ? [base, rowEqualArm] : [],
  });
  if (refusals.length) {
    for (const r of refusals) console.error(`REFUSED: ${r}`);
    console.error(
      `REFUSED: ${refusals.length} reason(s); this replay is not scored and no line, row or report is written.`
    );
    process.exit(2);
  }
  const report = scoreReplay(audits, file.rows, base, equalOn ? { equalWithinTol: true } : {});
  console.log(
    `replay ${rp}: ${report.replayRows} rows, ${report.replayRowsWithoutAudit} without an audited decision, ${report.duplicateReplayNodes.length} duplicate nodes; base arm "${report.base}"`
  );
  if (report.duplicateReplayNodes.length) problems++;
  // Nodes the harness refused (no arms): not replayed, never scored, counted per reason.
  const harnessRefused = harnessRefusals(audits, file);
  for (const [reason, c] of Object.entries(harnessRefused.byReason))
    console.log(
      `refused by the harness (${reason}): ${c.nodes} nodes, ${c.audited} with an audited decision; not replayed, not scored`
    );
  if (harnessRefused.alsoReplayed.length) {
    console.log(
      `refused AND replayed (a node is one or the other): ${harnessRefused.alsoReplayed.length}, first: ${harnessRefused.alsoReplayed.slice(0, 10).join(' ')}`
    );
    problems++;
  }
  const unaudited = Object.entries(report.changedWithoutAudit).filter(([, n]) => n > 0);
  if (unaudited.length)
    console.log(
      `changed at nodes no audit judged (not scored): ${unaudited.map(([a, n]) => `${a} ${n}`).join(', ')}`
    );
  for (const s of report.sources) {
    const agree = s.judgeAgreesWithAudit
      ? `; ported judge agrees with the audit verdict on ${s.judgeAgreesWithAudit.agree} of ${s.judgeAgreesWithAudit.judged}`
      : '';
    console.log(
      `\n${s.source} [${s.method}] audited ${s.audited} (bad ${s.auditedBad}); replayed ${s.replayed}, not replayed ${s.notReplayed}; base reproduces recorded ${s.baseReproducesRecorded}${agree}`
    );
    if (s.baseDiffers.length)
      console.log(
        `  base differs from the recorded action at ${s.baseDiffers.length} nodes (audit2: both arms judged as replayed; verdict-only: unjudged), first: ${s.baseDiffers.slice(0, 20).join(' ')}`
      );
    for (const a of s.arms) {
      const ev =
        s.method === 'audit-judge'
          ? ` | EV ${a.evSumBb >= 0 ? '+' : ''}${a.evSumBb} bb on ${a.evPriced} (mean ${a.evMeanBb}, se ${a.evSeBb ?? 'n/a'})`
          : '';
      console.log(
        `  ${a.arm.padEnd(34)} changed ${a.changed} (up ${a.moreAggressive}, down ${a.morePassive}) resized ${a.resized} illegal ${a.illegal} refused ${a.refused} errors ${a.errors} | fixed ${a.fixed} newly wrong ${a.newlyWrong} still wrong ${a.stillWrong} ok->ok ${a.okToOk} unjudged ${a.changedUnjudged} | unchanged ${a.unchanged} (bad unchanged ${a.unchangedBad})${ev}`
      );
      if (equalOn)
        console.log(
          `      equal class (proposal): equal ${a.equal ?? 0}${a.equalNodes?.length ? `; equal nodes: ${a.equalNodes.slice(0, 12).join(' ')}` : ''}`
        );
      // The priced judgement (nodes carrying the audit's prices), printed AFTER the verdict-only line above: information
      // beside the repo law's reading, never instead of it.
      for (const m of ['oneStreet', 'twoStreet'] as const) {
        const p = a.priced?.[m];
        if (!p) continue;
        console.log(
          `      priced, ${m === 'oneStreet' ? 'one-street' : 'two-street'} audit price: changes ${p.changes} (resizes ${p.resizes}: FIX ${p.resizeFixed} NEWLY WRONG ${p.resizeNewlyWrong}), priced ${p.priced}, unpriced ${p.unpriced} | FIX ${p.fixed} NEWLY WRONG ${p.newlyWrong} neutral ${p.neutral} | ${p.sumBb >= 0 ? '+' : ''}${p.sumBb} bb (mean ${p.meanBb}, se ${p.seBb ?? 'n/a'})${p.newlyWrongNodes.length ? `; newly wrong: ${p.newlyWrongNodes.slice(0, 12).join(' ')}` : ''}`
        );
      }
      for (const [r, c] of Object.entries(a.perReceipt))
        if (c.changed || c.unchangedBad)
          console.log(
            `      ${r}: changed ${c.changed}, fixed ${c.fixed}, newly wrong ${c.newlyWrong}, still wrong ${c.stillWrong}${s.method === 'audit-judge' ? `, EV ${c.evSumBb} bb on ${c.evPriced}` : ''}`
          );
    }
  }
  const eqLine = opt('equal-line');
  if (equalOn && eqLine)
    console.log(
      `\nEqual-class reading (${eqLine}; proposal, not an authority row): ${equalClassLine(report, eqLine)}`
    );
  const line = opt('line');
  if (line) console.log(`\nAuthority replay line (${line}): ${replayBarLine(report, line)}`);
  if (rowArm) {
    const set = opt('set');
    if (!set) throw new Error('--row needs --set <name of the audited decision set>');
    console.log(`\nAuthority Replay row(s) (${rowArm}), copy unedited:`);
    for (const row of replayBarRows(report, rowArm, { set, scorer: scorerCommit() }))
      console.log(row);
  }
  if (rowEqualArm && pl) {
    const need = (name: string): string => {
      const v = opt(name);
      if (!v) throw new Error(`--row-equal needs --${name}`);
      return v;
    };
    const out = need('receipt');
    try {
      const built = buildEqualClassRows({
        option: need('option'),
        set: need('set'),
        ruling: need('ruling'),
        auditRecord: need('audit-record'),
        scorer: scorerCommit(),
        base,
        arm: rowEqualArm,
        nodesText: read(pl),
        replayText,
        decisions: audits[0].decisions,
        replay: file.rows,
      });
      writeFileSync(out, built.receiptText);
      console.log(
        `\nThree-count Replay rows (${rowEqualArm}): copy BOTH unedited (the two-count row stays beside the three-count row); commit the receipt ${out} (sha256 ${built.receiptSha256}) as docs/horse-option-equal-class.d/${built.receipt.option}.<slug>.json:`
      );
      console.log(built.twoCountRow);
      console.log(built.threeCountRow);
      if (parseReplayBarRows(`${built.twoCountRow}\n${built.threeCountRow}`).rows.length !== 2)
        throw new Error('the two rows are not machine-readable');
    } catch (e) {
      console.error(`REFUSED: ${(e as Error).message}`);
      process.exit(2);
    }
  }
  if (verifyReceipt && pl) {
    const bad = verifyEqualClassReceipt(read(verifyReceipt), {
      nodesText: read(pl),
      replayText,
      decisions: audits[0].decisions,
      replay: file.rows,
    });
    if (bad.length) {
      for (const b of bad) console.error(`NOT REPRODUCED: ${b}`);
      problems++;
    } else
      console.log(
        `\nREPRODUCED: ${verifyReceipt} is the receipt these two files yield, byte for byte.`
      );
  }
  const json = opt('json');
  if (json) writeFileSync(json, JSON.stringify(report, null, 1) + '\n');
}
process.exitCode = problems ? 1 : 0;
