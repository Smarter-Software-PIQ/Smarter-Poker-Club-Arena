/**
 * ===========================================================================
 *  LAW: A RECEIPT'S POINTER NEVER CHANGES AN ACTION (2026-12-11, PLO lead-18 worker guard-v2)
 * ===========================================================================
 *
 * Each accepted Horse decision that carried an option receipt is kept with a pointer (street, seat, the accepted
 * action's ordinal in the hand's action list, the OFF action kind the option was given) so the option guard can
 * value the decision the receipt changed (HorseHandOptionReceipts.noteHandOptionReceiptPointers). This law pins:
 *
 *  A. COUNTING ONLY. The pointer is noted AFTER the action was accepted, by one synchronous call whose result is not
 *     read, from numbers already there (a list length, the accepted record's street, the seat). Nothing is evaluated
 *     a second time: the decision path (HorseLogic, the worker) does not know the pointer exists, and the worker's
 *     reply is unchanged.
 *  B. TOTAL AND BOUNDED. Whatever is handed in, the note never throws, never mutates the receipts it reads, keeps
 *     only exact receipts, at most HAND_OPTION_RECEIPT_POINTERS_PER_HAND_MAX per hand.
 *  C. NO CARD, AMOUNT OR PERSON. A row is a hand id, an ordinal, a receipt text, a street, a seat and an action word.
 *  D. ITS OWN TABLE AND WRITER. Written detached after the hand's commit, for hands with a person, to
 *     ca_horse_hand_receipt_decisions; the receipt rows and their writer are untouched.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  HAND_OPTION_RECEIPT_POINTERS_PER_HAND_MAX,
  handOptionReceiptPointersCopy,
  horseHandReceiptPointerRows,
  noteHandOptionReceiptPointers,
  type HandOptionReceiptPointer,
} from './HorseHandOptionReceipts.js';

const SRC = resolve(__dirname, '..');
const code = (p: string) => readFileSync(resolve(SRC, p), 'utf8');
const count = (s: string, needle: string | RegExp) =>
  typeof needle === 'string'
    ? s.split(needle).length - 1
    : (s.match(new RegExp(needle, 'g')) ?? []).length;
const HAND = '7a1e0f3c-0b5d-4c8e-9a1f-2b3c4d5e6f70';

describe('a receipt pointer never changes an action', () => {
  it('B. keeps only exact receipts with a valid node, never throws, never mutates what it reads', () => {
    const list: HandOptionReceiptPointer[] = [];
    const receipts = [
      { option: 'omahaRiverBluffIsPricedOnPeopleFolds', before: 'check', after: 'bet' },
      { option: 'omahaRiverBluffIsPricedOnPeopleFolds', before: 'check', after: 'bet' },
      { option: 'notAnOption', before: 'check', after: 'bet' },
      { option: 'omahaCheapCallEquityIsNodeKeyed', before: null, after: 'call' },
      { option: 'omahaFlopRaiseIsPriced', before: 'AsKd', after: 'raise' },
    ];
    const frozen = JSON.stringify(receipts);
    noteHandOptionReceiptPointers(list, receipts, { street: 'river', seat: 3, actionOrdinal: 17 });
    expect(JSON.stringify(receipts)).toBe(frozen);
    expect(list).toEqual([
      {
        receipt: 'omahaRiverBluffIsPricedOnPeopleFolds:check>bet',
        street: 'river',
        seat: 3,
        actionOrdinal: 17,
        offAction: 'check',
      },
      {
        receipt: 'omahaCheapCallEquityIsNodeKeyed:none>call',
        street: 'river',
        seat: 3,
        actionOrdinal: 17,
        offAction: null,
      },
    ]);
    for (const node of [
      null,
      undefined,
      { street: 'showdown', seat: 3, actionOrdinal: 1 },
      { street: 'river', seat: -1, actionOrdinal: 1 },
      { street: 'river', seat: 3, actionOrdinal: 1.5 },
      { street: 'river', seat: 3, actionOrdinal: 10_000 },
    ])
      expect(() => noteHandOptionReceiptPointers(list, receipts, node as never)).not.toThrow();
    expect(list).toHaveLength(2);
    for (const bad of [
      null,
      'x',
      7,
      {},
      [null],
      [
        {
          get option() {
            throw new Error('boom');
          },
        },
      ],
    ])
      expect(() =>
        noteHandOptionReceiptPointers(list, bad, { street: 'flop', seat: 1, actionOrdinal: 4 })
      ).not.toThrow();
    expect(() =>
      noteHandOptionReceiptPointers(null as never, receipts, {
        street: 'flop',
        seat: 1,
        actionOrdinal: 4,
      })
    ).not.toThrow();
    const many: HandOptionReceiptPointer[] = [];
    for (let i = 0; i < 200; i++)
      noteHandOptionReceiptPointers(many, [receipts[0]], {
        street: 'flop',
        seat: 1,
        actionOrdinal: i,
      });
    expect(many).toHaveLength(HAND_OPTION_RECEIPT_POINTERS_PER_HAND_MAX);
    expect(handOptionReceiptPointersCopy([])).toBeUndefined();
    expect(handOptionReceiptPointersCopy('x')).toBeUndefined();
  });

  it('C. a row holds no card, amount or person: closed keys, re-checked on the way out', () => {
    const rows = horseHandReceiptPointerRows(HAND, [
      {
        receipt: 'omahaFlopRaiseIsPriced:raise>call',
        street: 'flop',
        seat: 2,
        actionOrdinal: 9,
        offAction: 'raise',
      },
      {
        receipt: 'omahaFlopRaiseIsPriced:raise>call',
        street: 'flop',
        seat: 2,
        actionOrdinal: 9,
        offAction: 'raise',
      },
      {
        receipt: 'omahaFlopRaiseIsPriced:AsKd>call',
        street: 'flop',
        seat: 2,
        actionOrdinal: 9,
        offAction: 'raise',
      },
      {
        receipt: 'omahaFlopRaiseIsPriced:raise>call',
        street: 'flop',
        seat: 99,
        actionOrdinal: 9,
        offAction: 'raise',
      },
      {
        receipt: 'omahaFlopRaiseIsPriced:raise>call',
        street: 'flop',
        seat: 2,
        actionOrdinal: 9,
        offAction: 'Kd' as never,
      },
    ]);
    expect(rows).toEqual([
      {
        hand_id: HAND,
        action_ordinal: 9,
        receipt: 'omahaFlopRaiseIsPriced:raise>call',
        street: 'flop',
        seat: 2,
        off_action: 'raise',
      },
    ]);
    expect(Object.keys(rows[0]).sort()).toEqual([
      'action_ordinal',
      'hand_id',
      'off_action',
      'receipt',
      'seat',
      'street',
    ]);
    expect(horseHandReceiptPointerRows('', [])).toEqual([]);
    expect(horseHandReceiptPointerRows(HAND, null)).toEqual([]);
  });

  it('A. the table engine notes it after acceptance, one synchronous call, from a length read before the action', () => {
    const turns = code('engine/ServerTableEngineTurns.ts');
    expect(count(turns, 'noteHandOptionReceiptPointers(')).toBe(1);
    // read through any line breaks the formatter puts between the arguments
    const at =
      /noteHandOptionReceiptPointers\(\s*this\.currentHandOptionReceiptPointers,\s*pendingOptionReceipts,\s*\{/.exec(
        turns
      )?.index ?? -1;
    const counted = turns.indexOf(
      'countHandOptionReceipts(this.currentHandOptionReceipts, pendingOptionReceipts);'
    );
    expect(at).toBeGreaterThan(counted);
    expect(at - counted).toBeLessThan(400);
    expect(turns.slice(counted - 400, at)).toMatch(/if \(applied\) \{/);
    expect(turns.slice(at - 80, at)).not.toMatch(/\bawait\b|\bvoid\b|\.then\(|=\s*$/);
    // the ordinal is a length read, taken only when the decision carries a receipt, and read only by the note
    expect(turns).toMatch(
      /const receiptOrdinal =\s*Array\.isArray\(pendingOptionReceipts\) && pendingOptionReceipts\.length > 0\s*\? this\.currentHandActions\.length\s*: -1;/
    );
    expect(count(turns, 'receiptOrdinal')).toBe(3);
    // cleared at the deal, copied into the snapshot, handed to the hand save
    expect(
      count(
        code('engine/ServerTableEngineDealing.ts'),
        'this.currentHandOptionReceiptPointers = [];'
      )
    ).toBe(1);
    expect(
      count(
        code('engine/ServerTableEngineSettlement.ts'),
        'horseOptionReceiptPointers: snap.horseOptionReceiptPointers,'
      )
    ).toBe(1);
  });

  it('A. Lightning notes it beside its two counts, after the action landed', () => {
    const host = code('lightning/LightningHandHost.ts');
    expect(host).toMatch(
      /countHandOptionReceipts\(this\.optionReceipts, decision\.fast\?\.optionReceipts\);\s*this\.noteOptionReceiptPointers\(userId, decision\.fast\?\.optionReceipts\);/
    );
    expect(host).toMatch(
      /if \(r\.success\) countHandOptionReceipts\(this\.optionReceipts, fast\?\.optionReceipts\);\s*\/\/[^\n]*\n\s*if \(r\.success\) this\.noteOptionReceiptPointers\(userId, fast\?\.optionReceipts\);/
    );
    expect(count(host, 'this.noteOptionReceiptPointers(')).toBe(2);
  });

  it('A. the decision path does not know the pointer: HorseLogic and the worker are untouched', () => {
    for (const p of [
      'engine/HorseLogic.ts',
      'engine/horseDecision/workerRuntime.ts',
      'engine/horseDecision/protocol.ts',
    ])
      expect(code(p), p).not.toMatch(/ReceiptPointer|receipt_decisions|actionOrdinal/);
  });

  it('D. its own table and writer, detached after the commit, for hands with a person', () => {
    const save = code('services/supabase/handHistory.ts');
    expect(save).toMatch(
      /if \(\s*handId &&\s*inserted\.settlementCommitted &&\s*rosterHasHuman === true &&\s*params\.horseOptionReceiptPointers\?\.length\s*\)\s*void writeHorseHandReceiptPointers\(handId, params\.horseOptionReceiptPointers\);/
    );
    expect(save).not.toMatch(/await\s+writeHorseHandReceiptPointers/);
    const writer = code('services/HorseHandReceiptDecisions.ts');
    expect(writer).toContain(
      "export const HORSE_HAND_RECEIPT_POINTERS_TABLE = 'ca_horse_hand_receipt_decisions';"
    );
    expect(writer).toContain(
      ".upsert(rows, { onConflict: 'hand_id,action_ordinal,receipt', ignoreDuplicates: true })"
    );
    expect(writer).not.toMatch(/\.update\(|\.delete\(|\.rpc\(|ca_horse_hand_receipts'/);
    const host = code('lightning/LightningHandHost.ts');
    expect(host).toMatch(
      /if \(receiptPointers && this\.hasHumanParticipant\(\)\)\s*void writeHorseHandReceiptPointers\(out\.value\.handHistoryId, receiptPointers\);/
    );
  });
});
