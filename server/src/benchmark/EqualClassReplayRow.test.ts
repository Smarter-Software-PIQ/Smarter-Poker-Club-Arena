/**
 * The three-count Replay row and its receipt (benchmark/EqualClassReplayRow.ts, CLI --row-equal and
 * --verify-equal-receipt; 2026-12-13). Synthetic, anonymized placed nodes (hand ids 9113xx) in the real `--placed`
 * format with HVH-TRN2-style prices. The law that reads the row: engine/EveryHorseOptionRecordsItsReplay.law.test.ts.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  parseReplayBarRows,
  parseReplayJsonl,
  placedDecisions,
  replayBarRows,
  scoreReplay,
} from './AuditedDecisionReplay.js';
import {
  buildEqualClassRows,
  equalClassReceiptProblems,
  receiptNodeId,
  sha256Hex,
  verifyEqualClassReceipt,
  type EqualClassReceipt,
} from './EqualClassReplayRow.js';

const SERVER_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const pr = (tol: number, call: number, allIn?: number) => ({
  tol,
  oneStreet: { fold: 0, call },
  twoStreet: { fold: 0, call },
  ...(allIn === undefined ? {} : { raise: [[25, allIn, allIn]] }),
});
const node = (hand: string, cls: 'ok' | 'bad', action: string, prices?: unknown) =>
  JSON.stringify({
    hand,
    seat: 3,
    street: 'preflop',
    k: 0,
    recorded: { action, amount: action === 'call' ? 1 : 0 },
    verdict: cls === 'bad' ? 'MISTAKE' : 'CORRECT',
    cls,
    ...(cls === 'bad' ? { better: ['call'] } : {}),
    ...(prices ? { prices } : {}),
  });
const OPTIONS = { off: {}, on: { anOption: 'on' } };
const move = (hand: string, off: string, on: string, declare = true) =>
  JSON.stringify({
    hand,
    seat: 3,
    street: 'preflop',
    k: 0,
    arms: {
      off: {
        action: off,
        amount: off === 'call' ? 1 : 0,
        ...(declare ? { options: OPTIONS.off } : {}),
      },
      on: {
        action: on,
        amount: on === 'all_in' ? 25 : on === 'call' ? 1 : 0,
        ...(declare ? { options: OPTIONS.off } : {}),
      },
    },
  });
// 2 fixed (MISTAKE fold -> call); 1 newly wrong (CORRECT call -> all-in priced 1.5 below the call, tol 0.5);
// 3 equal (CORRECT call -> all-in priced above the call); 1 newly wrong without prices (never equal).
const NODES =
  [
    node('911301', 'bad', 'fold', pr(0.5, 3, -2)),
    node('911302', 'bad', 'fold', pr(0.5, 3, -2)),
    node('911303', 'ok', 'call', pr(0.5, 2, 0.5)),
    node('911304', 'ok', 'call', pr(0.5, 1, 1.2)),
    node('911305', 'ok', 'call', pr(0.5, 1, 0.6)),
    node('911306', 'ok', 'fold', pr(0.5, 0.3, -4)),
    node('911307', 'ok', 'call'),
  ].join('\n') + '\n';
const replayText = (declare = true) =>
  [
    move('911301', 'fold', 'call', declare),
    move('911302', 'fold', 'call', declare),
    move('911303', 'call', 'all_in', declare),
    move('911304', 'call', 'all_in', declare),
    move('911305', 'call', 'all_in', declare),
    move('911306', 'fold', 'call', declare),
    move('911307', 'call', 'fold', declare),
  ].join('\n') + '\n';
const RECORD = 'docs/audits/2026-12-13-synthetic/README.md';
const input = (nodesText = NODES, replay = replayText()) => ({
  option: 'anOption',
  set: 'SYN-TRN restricted',
  scorer: '86ab7637d9e',
  base: 'off',
  arm: 'on',
  ruling: '2026-12-13',
  auditRecord: RECORD,
  nodesText,
  replayText: replay,
  decisions: placedDecisions(nodesText).decisions,
  replay: parseReplayJsonl(replay),
});

describe('the three-count Replay row and its receipt', () => {
  it('writes both rows from the same two files: the two-count row is exactly --row, the three-count row moves only the equal moves', () => {
    const i = input();
    const b = buildEqualClassRows(i);
    const plain = scoreReplay([{ source: 'placed', decisions: i.decisions }], i.replay, 'off');
    expect(b.twoCountRow).toBe(replayBarRows(plain, 'on', { set: i.set, scorer: i.scorer })[0]);
    expect(b.twoCountRow).toContain('fixed 2; newlyWrong 5; changed 7;');
    expect(b.threeCountRow).toContain('fixed 2; newlyWrong 2; equal 3; changed 7;');
    const rows = parseReplayBarRows(`${b.twoCountRow}\n${b.threeCountRow}`);
    expect(rows.malformed).toEqual([]);
    const three = rows.rows[1];
    expect(three.state === 'RUN' && three.equalClass).toEqual({
      equal: 3,
      receipt: b.receiptSha256,
      ruling: '2026-12-13',
    });
    expect(b.receiptSha256).toBe(sha256Hex(b.receiptText));
  });

  it('the receipt recomputes, pins its inputs by hash and carries no hand id', () => {
    const b = buildEqualClassRows(input());
    const r = JSON.parse(b.receiptText) as EqualClassReceipt;
    expect(equalClassReceiptProblems(r)).toEqual([]);
    expect(r.inputs).toEqual({
      nodesSha256: sha256Hex(NODES),
      replaySha256: sha256Hex(replayText()),
      auditRecord: RECORD,
    });
    expect(r.verdictOnly).toEqual({ fixed: 2, newlyWrong: 5, changed: 7 });
    expect(r.equalClass).toEqual({ fixed: 2, newlyWrong: 2, equal: 3, changed: 7 });
    expect(r.equalNodes.map((n) => n.node).sort()).toEqual(
      ['911304', '911305', '911306'].map((h) => receiptNodeId(`${h}:3:preflop:0`)).sort()
    );
    expect(b.receiptText).not.toMatch(/9113\d\d/);
    // The tolerance in the receipt is the node's own.
    expect(r.equalNodes.every((n) => n.prices.tol === 0.5)).toBe(true);
  });

  it('a receipt that does not stand on its own is named: counts, a node that is not equal, an unpriced action, a missing hash', () => {
    const fresh = () => JSON.parse(buildEqualClassRows(input()).receiptText) as EqualClassReceipt;
    const bad = (mutate: (r: EqualClassReceipt) => void) => {
      const r = fresh();
      mutate(r);
      return equalClassReceiptProblems(r).join(' | ');
    };
    expect(bad((r) => void (r.equalClass.equal = 5))).toContain(
      'is not the verdict-only newlyWrong'
    );
    expect(bad((r) => void (r.equalClass.fixed = 3))).toContain('equal never adds to fixed');
    expect(bad((r) => void r.equalNodes.pop())).toContain('2 equal nodes are listed for equal 3');
    expect(bad((r) => void (r.equalNodes[0].action = 'bet'))).toContain('not priced by the node');
    expect(
      bad((r) => void (r.equalNodes[0].prices = { ...r.equalNodes[0].prices, tol: 0 }))
    ).toContain('prices refused');
    expect(bad((r) => void (r.inputs.nodesSha256 = 'abc'))).toContain('inputs needs the sha256');
    expect(bad((r) => void (r.inputs.auditRecord = 'docs/audits/../../x'))).toContain(
      'inputs.auditRecord is not a path under docs/audits/'
    );
    expect(equalClassReceiptProblems(null)).toEqual(['the receipt is not a JSON object']);
  });

  it('refuses, writing nothing, where the class cannot apply or moved nothing', () => {
    const noPrices = NODES.split('\n')
      .filter(Boolean)
      .map((l) => {
        const o = JSON.parse(l) as Record<string, unknown>;
        delete o.prices;
        return JSON.stringify(o);
      })
      .join('\n');
    expect(() => buildEqualClassRows(input(noPrices))).toThrow(/carries no prices/);
    const noneEqual = [
      node('911301', 'bad', 'fold', pr(0.5, 3, -2)),
      node('911303', 'ok', 'call', pr(0.5, 2, 0.5)),
    ].join('\n');
    const replay = [move('911301', 'fold', 'call'), move('911303', 'call', 'all_in')].join('\n');
    expect(() => buildEqualClassRows(input(noneEqual, replay))).toThrow(/no decision is equal/);
    expect(() => buildEqualClassRows({ ...input(), arm: 'other' })).toThrow(/arm other is absent/);
    expect(() => buildEqualClassRows({ ...input(), ruling: 'today' })).toThrow(/ruling date/);
  });

  it("the reviewer's check: the receipt is rebuilt from the frozen set and the replay output, byte for byte", () => {
    const i = input();
    const b = buildEqualClassRows(i);
    expect(verifyEqualClassReceipt(b.receiptText, i)).toEqual([]);
    // Another nodes file (one tolerance widened so one more move would be equal) is not the receipt's set.
    const widened = NODES.replace(
      '"tol":0.5,"oneStreet":{"fold":0,"call":2}',
      '"tol":2,"oneStreet":{"fold":0,"call":2}'
    );
    expect(widened).not.toBe(NODES);
    expect(verifyEqualClassReceipt(b.receiptText, input(widened))).toEqual([
      'the nodes file is not the one the receipt names (sha256 differs)',
    ]);
    // A receipt whose listed prices were edited (and so re-hashed by its author) is caught against the files.
    const r = JSON.parse(b.receiptText) as EqualClassReceipt;
    r.equalNodes[0].prices = { ...r.equalNodes[0].prices, tol: 0.75 };
    expect(verifyEqualClassReceipt(JSON.stringify(r, null, 1) + '\n', i)).toEqual([
      'the receipt rebuilt from the files differs from the committed receipt',
    ]);
  });

  it('the CLI: --row-equal is the one path to a three-count row; every other route to an authority row with the class is refused', () => {
    const dir = mkdtempSync(join(tmpdir(), 'equal-class-row-'));
    try {
      const nodes = join(dir, 'nodes.jsonl');
      const replay = join(dir, 'replay.jsonl');
      const undeclared = join(dir, 'replay-undeclared.jsonl');
      const receipt = join(dir, 'receipt.json');
      writeFileSync(nodes, NODES);
      writeFileSync(replay, replayText());
      writeFileSync(undeclared, replayText(false));
      const run = (extra: string[], replayFile = replay) =>
        spawnSync(
          process.execPath,
          [
            '--import',
            'tsx',
            'scripts/audited-decision-replay.ts',
            '--placed',
            nodes,
            '--replay',
            replayFile,
            ...extra,
          ],
          { cwd: SERVER_DIR, encoding: 'utf8', timeout: 240_000 }
        );
      const ROW = [
        '--row-equal',
        'on',
        '--set',
        'SYN-TRN restricted',
        '--option',
        'anOption',
        '--ruling',
        '2026-12-13',
        '--audit-record',
        RECORD,
        '--receipt',
        receipt,
        '--scorer-commit',
        '86ab7637d9e',
      ];
      // The #13169 guard stays for the two-count output.
      const twoCount = run([
        '--equal-within-tol',
        '--row',
        'on',
        '--set',
        'S',
        '--scorer-commit',
        'abcdef1',
      ]);
      expect(twoCount.status).toBe(2);
      expect(twoCount.stderr).toContain('The three-count row has its own path: --row-equal');
      // --row-equal with the class already on, or with --row, is refused.
      for (const extra of [['--equal-within-tol'], ['--row', 'on']]) {
        const r = run([...ROW, ...extra]);
        expect(r.status, extra.join(' ')).toBe(2);
        expect(existsSync(receipt)).toBe(false);
      }
      // Arms whose option set is not declared write no authority row, two-count or three-count.
      const und = run(ROW, undeclared);
      expect(und.status).toBe(2);
      expect(existsSync(receipt)).toBe(false);
      // A missing ruling date: refused, nothing written.
      const noRuling = run(ROW.filter((x, k) => x !== '--ruling' && ROW[k - 1] !== '--ruling'));
      expect(noRuling.status).not.toBe(0);
      expect(existsSync(receipt)).toBe(false);
      // The path itself.
      const ok = run(ROW);
      expect(ok.stderr).toBe('');
      expect(ok.status).toBe(0);
      const text = readFileSync(receipt, 'utf8');
      const b = buildEqualClassRows(input());
      expect(text).toBe(b.receiptText);
      expect(ok.stdout).toContain(b.twoCountRow);
      expect(ok.stdout).toContain(b.threeCountRow);
      expect(ok.stdout).toContain('copy BOTH unedited');
      // The reviewer's check from the files.
      const verified = run(['--verify-equal-receipt', receipt]);
      expect(verified.status).toBe(0);
      expect(verified.stdout).toContain('REPRODUCED');
      writeFileSync(receipt, text.replace('"tol": 0.5', '"tol": 0.6'));
      const forged = run(['--verify-equal-receipt', receipt]);
      expect(forged.status).toBe(1);
      expect(forged.stderr).toContain('NOT REPRODUCED');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 480_000);
});
