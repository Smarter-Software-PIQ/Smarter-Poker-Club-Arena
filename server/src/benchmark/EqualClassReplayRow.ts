/**
 * The three-count Replay row (fixed / newly wrong / equal) and its receipt: the ONE path by which the scorer's equal
 * class (AuditedDecisionReplay ScoreOptions.equalWithinTol, #13169) may reach an option authority file
 * (2026-12-13 amendment of engine/EveryHorseOptionRecordsItsReplay.law.test.ts; lead-20 ruling of that day).
 *
 * WHAT "EQUAL" IS. Unchanged from #13169: a changed decision, away from an action the audit marks CORRECT, to an
 * action the node's OWN frozen prices put within the node's OWN tolerance of the best action the node prices, under
 * every price model the node carries (placedEqualWithinTol). The tolerance is a field of the audit set's node. Nothing
 * here takes a tolerance, a price or a count from a caller, an option or a pull request.
 *
 * WHY A RECEIPT. The audited sets hold hand ids and Horse hole cards and are not in this (public) repository, so the
 * law cannot re-score a row in the build. buildEqualClassRows scores the same two files twice (verdict-only, and with
 * the class) and writes, beside the rows, a receipt: the sha256 of the nodes file and of the replay file it read, the
 * counts of both readings, and for every node counted equal a hash of its node key, the arm's action and amount, and
 * the node's prices as the audit froze them (EVs in bb and the tolerance: no hand, tournament or user id, no card).
 * The three-count row carries the sha256 of that receipt. The law (which reads the committed receipt) then
 *   - recomputes placedEqualWithinTol on every listed node from the listed prices, and requires the number of nodes
 *     to be the row's equal count: a count typed by hand has no receipt with its hash, and a receipt edited by hand
 *     either changes its hash or fails the recomputation;
 *   - requires the receipt's nodes hash to be written in the audit's own committed record (docs/audits/...).
 * Anyone holding the frozen set and the replay output re-derives the receipt byte for byte with
 * verifyEqualClassReceipt (CLI --verify-equal-receipt): that is the reviewer's check that the listed prices are the
 * set's own.
 *
 * LIMITS. The receipt proves the arithmetic and pins the inputs by hash; it cannot prove, inside the build, that the
 * listed prices are the frozen set's (the set is not in the repository): that is --verify-equal-receipt, run by the
 * independent reviewer the register (.github/CODEOWNERS, independent-review: required) demands for every pull request
 * that adds or changes a receipt. The class says nothing about whether the audit's price model still describes
 * today's opponents (docs/horse-root-causes.d/a-change-between-two-actions-the-audit-accepts-was-counted-as-a-new-mistake.md).
 */
import { createHash } from 'node:crypto';
import {
  EQUAL_CLASS_NAME,
  nodeKey,
  parsePlacedPrices,
  parseReplayBarRows,
  placedEqualWithinTol,
  replayBarRows,
  scoreReplay,
  type AuditedDecision,
  type PlacedPrices,
  type ReplayRow,
} from './AuditedDecisionReplay.js';

export const EQUAL_CLASS_RECEIPT_SCHEMA = 'horse-replay-equal-class-receipt/v1';
/** Where receipts are committed: `<option>.<slug>.json` (README.md there is not a receipt). */
export const EQUAL_CLASS_RECEIPT_DIR = 'docs/horse-option-equal-class.d';
/** The audit record that names the frozen set's hash lives under this folder. */
export const AUDIT_RECORD_PREFIX = 'docs/audits/';

export const sha256Hex = (text: string): string =>
  createHash('sha256').update(text, 'utf8').digest('hex');
/** A node key (hand:seat:street:k) as the receipt carries it: hashed, so no hand id enters the repository. */
export const receiptNodeId = (key: string): string => sha256Hex(key).slice(0, 24);

export interface EqualClassReceiptNode {
  node: string;
  action: string;
  amount: number | null;
  prices: PlacedPrices;
}
export interface EqualClassReceipt {
  schema: typeof EQUAL_CLASS_RECEIPT_SCHEMA;
  option: string;
  set: string;
  arm: string;
  base: string;
  scorer: string;
  class: typeof EQUAL_CLASS_NAME;
  inputs: { nodesSha256: string; replaySha256: string; auditRecord: string };
  audited: number;
  replayed: number;
  pricedDecisions: number;
  verdictOnly: { fixed: number; newlyWrong: number; changed: number };
  equalClass: { fixed: number; newlyWrong: number; equal: number; changed: number };
  equalNodes: EqualClassReceiptNode[];
}

export interface EqualClassRowInput {
  option: string;
  set: string;
  scorer: string;
  base: string;
  arm: string;
  /** The date of the lead ruling that allows a three-count row on this set for this option (YYYY-MM-DD). */
  ruling: string;
  /** Repository path of the audit's committed record, under docs/audits/, that names the nodes file's sha256. */
  auditRecord: string;
  /** The exact text of the frozen set's placed nodes file and of the option's replay output (hashed as read). */
  nodesText: string;
  replayText: string;
  /** The same two files, parsed by the scorer's own readers (placedDecisions, parseReplayFile). */
  decisions: AuditedDecision[];
  replay: ReplayRow[];
}
export interface EqualClassRows {
  receipt: EqualClassReceipt;
  /** The receipt as committed: serializeEqualClassReceipt(receipt). */
  receiptText: string;
  receiptSha256: string;
  /** The verdict-only row, exactly as --row prints it. It stays in the file beside the three-count row. */
  twoCountRow: string;
  threeCountRow: string;
}

export const serializeEqualClassReceipt = (r: EqualClassReceipt): string =>
  JSON.stringify(r, null, 1) + '\n';

/**
 * Scores one arm of one placed, priced set both ways and returns the two rows and the receipt. Throws, writing
 * nothing, when the class cannot apply or moved nothing: a three-count row exists only where it differs from the
 * two-count row and can be recomputed.
 */
export function buildEqualClassRows(i: EqualClassRowInput): EqualClassRows {
  const fail = (why: string): never => {
    throw new Error(`three-count row: ${why}`);
  };
  if (!/^[A-Za-z][A-Za-z0-9]*$/.test(i.option)) fail('--option is the option name');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(i.ruling) || Number.isNaN(Date.parse(`${i.ruling}T00:00:00Z`)))
    fail('the ruling date is YYYY-MM-DD');
  if (!i.auditRecord.startsWith(AUDIT_RECORD_PREFIX) || i.auditRecord.includes('..'))
    fail(`the audit record is a repository path under ${AUDIT_RECORD_PREFIX}`);
  if (i.decisions.some((d) => d.source !== 'placed'))
    fail('only a placed set carries the audit prices the class reads');
  const audits = [{ source: 'placed' as const, decisions: i.decisions }];
  const vo = scoreReplay(audits, i.replay, i.base);
  const eq = scoreReplay(audits, i.replay, i.base, { equalWithinTol: true });
  const sv = vo.sources[0];
  const se = eq.sources[0];
  const av = sv.arms.find((a) => a.arm === i.arm);
  const ae = se.arms.find((a) => a.arm === i.arm);
  if (!av || !ae) return fail(`arm ${i.arm} is absent from the replay`);
  if (!se.pricedDecisions)
    fail(
      'the set carries no prices, so the equal class cannot apply (HVH48 sets): the two-count row is the only row'
    );
  const equal = ae.equal ?? 0;
  if (equal === 0) fail('no decision is equal: the two-count row is the only row');
  if (
    ae.fixed !== av.fixed ||
    ae.changed !== av.changed ||
    ae.newlyWrong + equal !== av.newlyWrong ||
    (ae.equalNodes ?? []).length !== equal
  )
    fail('the two readings disagree outside the equal class (scorer defect; nothing written)');
  const byKey = new Map(i.decisions.map((d) => [nodeKey(d.node), d]));
  const rowByKey = new Map(i.replay.map((r) => [nodeKey(r), r]));
  const equalNodes: EqualClassReceiptNode[] = (ae.equalNodes ?? [])
    .map((key) => {
      const d = byKey.get(key);
      const a = rowByKey.get(key)?.arms[i.arm];
      if (!d?.prices || !a) return fail(`equal node without prices or arm (${receiptNodeId(key)})`);
      return {
        node: receiptNodeId(key),
        action: a.action,
        amount: typeof a.amount === 'number' ? a.amount : null,
        prices: d.prices,
      };
    })
    .sort((x, y) => x.node.localeCompare(y.node));
  const receipt: EqualClassReceipt = {
    schema: EQUAL_CLASS_RECEIPT_SCHEMA,
    option: i.option,
    set: i.set.trim(),
    arm: i.arm,
    base: i.base,
    scorer: i.scorer,
    class: EQUAL_CLASS_NAME,
    inputs: {
      nodesSha256: sha256Hex(i.nodesText),
      replaySha256: sha256Hex(i.replayText),
      auditRecord: i.auditRecord,
    },
    audited: sv.audited,
    replayed: sv.replayed,
    pricedDecisions: se.pricedDecisions ?? 0,
    verdictOnly: { fixed: av.fixed, newlyWrong: av.newlyWrong, changed: av.changed },
    equalClass: { fixed: ae.fixed, newlyWrong: ae.newlyWrong, equal, changed: ae.changed },
    equalNodes,
  };
  const problems = equalClassReceiptProblems(receipt);
  if (problems.length) fail(`the receipt does not recompute: ${problems.join('; ')}`);
  const receiptText = serializeEqualClassReceipt(receipt);
  const receiptSha256 = sha256Hex(receiptText);
  const [twoCountRow, ...more] = replayBarRows(vo, i.arm, { set: i.set, scorer: i.scorer });
  if (more.length) fail('one source, one row');
  const marker = `newlyWrong ${av.newlyWrong}; `;
  if (twoCountRow.split(marker).length !== 2) fail('the two-count row is not in the row format');
  const threeCountRow = `${twoCountRow.replace(marker, `newlyWrong ${ae.newlyWrong}; equal ${equal}; `)}; class ${EQUAL_CLASS_NAME}; receipt ${receiptSha256}; ruling ${i.ruling}`;
  const parsed = parseReplayBarRows(threeCountRow).rows[0];
  if (!parsed || parsed.state !== 'RUN' || !parsed.equalClass)
    fail(`not machine-readable: ${threeCountRow}`);
  return { receipt, receiptText, receiptSha256, twoCountRow, threeCountRow };
}

const isCount = (x: unknown): x is number => typeof x === 'number' && Number.isInteger(x) && x >= 0;
const isHex64 = (x: unknown): x is string => typeof x === 'string' && /^[0-9a-f]{64}$/.test(x);

/**
 * Every way a receipt fails to stand on its own; [] when it recomputes. Pure: reads nothing but the receipt. Each
 * listed node is re-judged with the scorer's own placedEqualWithinTol on the listed prices.
 */
export function equalClassReceiptProblems(x: unknown): string[] {
  const out: string[] = [];
  if (!x || typeof x !== 'object' || Array.isArray(x)) return ['the receipt is not a JSON object'];
  const r = x as Partial<EqualClassReceipt>;
  if (r.schema !== EQUAL_CLASS_RECEIPT_SCHEMA)
    out.push(`schema is not ${EQUAL_CLASS_RECEIPT_SCHEMA}`);
  if (r.class !== EQUAL_CLASS_NAME) out.push(`class is not ${EQUAL_CLASS_NAME}`);
  for (const k of ['option', 'set', 'arm', 'base'] as const)
    if (typeof r[k] !== 'string' || !r[k]) out.push(`${k} is missing`);
  if (typeof r.scorer !== 'string' || !/^[0-9a-f]{7,40}$/.test(r.scorer))
    out.push('scorer is not a commit');
  const inp = r.inputs;
  if (!inp || !isHex64(inp.nodesSha256) || !isHex64(inp.replaySha256))
    out.push('inputs needs the sha256 of the nodes file and of the replay file');
  if (
    !inp ||
    typeof inp.auditRecord !== 'string' ||
    !inp.auditRecord.startsWith(AUDIT_RECORD_PREFIX) ||
    inp.auditRecord.includes('..')
  )
    out.push(`inputs.auditRecord is not a path under ${AUDIT_RECORD_PREFIX}`);
  const vo = r.verdictOnly;
  const ec = r.equalClass;
  const nodes = r.equalNodes;
  if (
    !vo ||
    !ec ||
    ![vo.fixed, vo.newlyWrong, vo.changed, ec.fixed, ec.newlyWrong, ec.equal, ec.changed].every(
      isCount
    ) ||
    !Array.isArray(nodes)
  )
    return [...out, 'verdictOnly, equalClass (whole numbers) and equalNodes are required'];
  if (![r.audited, r.replayed, r.pricedDecisions].every(isCount))
    out.push('audited, replayed and pricedDecisions are whole numbers');
  if (ec.fixed !== vo.fixed)
    out.push(
      `fixed differs between the readings (${vo.fixed} and ${ec.fixed}): equal never adds to fixed`
    );
  if (ec.changed !== vo.changed) out.push('changed differs between the readings');
  if (ec.newlyWrong + ec.equal !== vo.newlyWrong)
    out.push(
      `newlyWrong ${ec.newlyWrong} + equal ${ec.equal} is not the verdict-only newlyWrong ${vo.newlyWrong}: an equal move is a verdict-only newly-wrong move and nothing else`
    );
  if (ec.equal < 1) out.push('equal is 0: there is no three-count row to record');
  if (isCount(r.pricedDecisions) && ec.equal > r.pricedDecisions)
    out.push('more equal moves than priced decisions');
  if (nodes.length !== ec.equal)
    out.push(
      `${nodes.length} equal nodes are listed for equal ${ec.equal}: every equal move is listed, once`
    );
  const seen = new Set<string>();
  nodes.forEach((n: Partial<EqualClassReceiptNode> | null, idx) => {
    const at = `equalNodes[${idx}]`;
    if (!n || typeof n.node !== 'string' || !/^[0-9a-f]{24}$/.test(n.node))
      return void out.push(`${at}: node is not a hashed node key`);
    if (seen.has(n.node)) out.push(`${at}: node ${n.node} is listed twice`);
    seen.add(n.node);
    if (typeof n.action !== 'string') return void out.push(`${at}: action is missing`);
    const prices = parsePlacedPrices(n.prices);
    if (typeof prices === 'string') return void out.push(`${at}: prices refused (${prices})`);
    if (!(prices.tol > 0)) return void out.push(`${at}: the node's tolerance must be above 0`);
    const verdict = placedEqualWithinTol(prices, n.action, n.amount ?? null);
    if (verdict !== true)
      out.push(
        `${at}: ${n.action} is ${verdict === null ? 'not priced by the node' : "more than the node's tolerance below its best priced action"}: not equal`
      );
  });
  return out;
}

/**
 * The reviewer's check with the frozen set and the replay output in hand: rebuild the receipt from the files and
 * compare it with the committed one, byte for byte. [] when it reproduces.
 */
export function verifyEqualClassReceipt(
  committedText: string,
  files: Pick<EqualClassRowInput, 'nodesText' | 'replayText' | 'decisions' | 'replay'>
): string[] {
  let committed: EqualClassReceipt;
  try {
    committed = JSON.parse(committedText) as EqualClassReceipt;
  } catch {
    return ['the committed receipt is not JSON'];
  }
  const own = equalClassReceiptProblems(committed);
  if (own.length) return own;
  let rebuilt: EqualClassRows;
  try {
    rebuilt = buildEqualClassRows({
      ...files,
      option: committed.option,
      set: committed.set,
      scorer: committed.scorer,
      base: committed.base,
      arm: committed.arm,
      ruling: '2000-01-01',
      auditRecord: committed.inputs.auditRecord,
    });
  } catch (e) {
    return [`the files do not yield a receipt: ${(e as Error).message}`];
  }
  const out: string[] = [];
  if (rebuilt.receipt.inputs.nodesSha256 !== committed.inputs.nodesSha256)
    out.push('the nodes file is not the one the receipt names (sha256 differs)');
  if (rebuilt.receipt.inputs.replaySha256 !== committed.inputs.replaySha256)
    out.push('the replay file is not the one the receipt names (sha256 differs)');
  if (!out.length && rebuilt.receiptText !== committedText)
    out.push('the receipt rebuilt from the files differs from the committed receipt');
  return out;
}
