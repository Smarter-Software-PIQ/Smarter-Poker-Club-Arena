/**
 * LAW: A HORSE DECISION RECORD NAMES THE TRIAL STATE THE DECISION RAN UNDER (2026-12-26, PLO lead-27 worker
 * trialsafe31; record: docs/horse-root-causes.d/a-decision-record-did-not-name-the-trial-state-it-ran-under.md).
 *
 * WHY. A randomised option trial (HorseOptionTrial.ts) flips its one option in the hands it treats. What was acted on
 * was kept per HAND only: one detached receipt row for a hand the option changed. The stored decision record, the row
 * every replay and grade reads, named no option state, so nothing readable said which decisions of a treated hand ran
 * flipped (a later decision the screen refused ran as switched), and a lost receipt hid a treated hand.
 *
 * WHAT. Every input is the real producer's: the trial is the engine's parse (parseOptionTrialConfig), the receipts are
 * the engine's own (optionTrialDecisionOf + optionTrialReceiptOf, and trialReceiptAfterSecondLook for a decision looked
 * at twice), the record is built by noteHorseDecisionRecord, the row by horseDecisionRecordRow, and the read-back by
 * horseDecisionTrialStateOf.
 *  - a decision inside a trial carries `tr` = ["t-<trial>", applied, treated], through entry -> list -> row -> JSON;
 *  - applied is what the Horse ACTED on: a treated hand whose change the screen refused stores 0, and a second look
 *    that replaced the fast answer stores the second look's;
 *  - a decision outside a trial stores nothing, and its record is byte for byte what it was;
 *  - the stored text passes the row's no-card CHECK for every trial id (a bare id that starts "7d" would not);
 *  - the table engine hands the acted answer's receipt to the record at the one place a record is kept.
 * Fails on the code before it: the entry had no `tr`, so every stored record of a treated decision read as untreated.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  HORSE_DECISION_RECORD_ENTRY_FIELDS,
  HORSE_DECISION_RECORD_FIELD_PRESENCE,
  horseDecisionRecordEntryInputs,
  horseDecisionRecordRow,
  horseDecisionTrialStateOf,
  noteHorseDecisionRecord,
  type PendingHorseDecisionRecord,
} from './HorseDecisionRecord.js';
import {
  optionTrialReceiptOf,
  parseOptionTrialConfig,
  type OptionTrialDecision,
} from './HorseOptionTrial.js';
import { trialReceiptAfterSecondLook } from './HorseTrialHandReceipts.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const NOW = Date.parse('2026-12-28T00:00:00.000Z');
const HAND = '00000000-0000-4000-8000-000000000041';
/** The CHECK of public.ca_horse_decision_records (20261214035854): no JSON string may start with a rank and a suit. */
const NO_CARD = /"[2-9TJQKA][shdc]/;

const trialOf = (id: string) =>
  parseOptionTrialConfig(
    {
      version: 2,
      trials: [
        {
          trial_id: id,
          option: 'omahaCardImpact',
          game: 'plo45',
          direction: 'turn_off',
          streets: ['turn', 'river'],
          share_bp: 5000,
          extended: true,
          starts_at: '2026-12-27T12:00:00.000Z',
          expires_at: '2027-02-07T12:00:00.000Z',
          declared_changes: ['check>bet', 'bet>check', 'bet>bet'],
        },
      ],
    },
    NOW
  ).trial!;
const ID = '7d1f3a52-6c1e-4b7a-9e55-2f0a8c4d9b11';
const decision = (treated: boolean, id = ID): OptionTrialDecision => ({
  trial: trialOf(id),
  treated,
  arm: treated ? 'off' : 'on',
  game: 'plo5',
  handKey: '00000000-0000-4000-8000-000000000007:41',
});
const BET = { action: 'bet', amount: 244 };
const CHECK = { action: 'check', amount: 0 };

/** One accepted decision's record, kept as the table engine keeps it. */
function kept(trial: unknown, ordinal = 17): PendingHorseDecisionRecord[] {
  const list: PendingHorseDecisionRecord[] = [];
  noteHorseDecisionRecord(
    list,
    'h1',
    { r: 'reference' },
    { seat: 3, actionOrdinal: ordinal, executed: 'check', trial }
  );
  return list;
}
const rowOf = (list: PendingHorseDecisionRecord[]) =>
  horseDecisionRecordRow(
    HAND,
    {
      playedAt: '2026-12-28T00:00:00.000Z',
      hasHuman: true,
      tournament: false,
      gameVariant: 'plo5',
      bigBlind: 2,
    },
    list,
    [{ userId: 'h1', isHorse: true }]
  );

describe('LAW: a decision record names the trial state it ran under', () => {
  it('the field is declared, carried only when it applies, and read back', () => {
    expect(HORSE_DECISION_RECORD_ENTRY_FIELDS).toContain('tr');
    expect(HORSE_DECISION_RECORD_FIELD_PRESENCE.tr).toBe('when_it_applies');
    expect(trialOf(ID)).not.toBeNull();
  });

  it('a treated decision the Horse acted on flipped: [trial, 1, 1], through the row and its JSON', () => {
    const receipt = optionTrialReceiptOf(decision(true), BET, CHECK, true);
    expect(receipt).toMatchObject({ trialId: ID, treated: true, applied: true, arm: 'off' });
    const list = kept(receipt);
    expect(list[0]!.entry.tr).toEqual([`t-${ID}`, 1, 1]);
    const row = rowOf(list)!;
    const stored = JSON.parse(JSON.stringify(row.decisions[0])) as { tr?: unknown };
    expect(stored.tr).toEqual([`t-${ID}`, 1, 1]);
    expect(horseDecisionTrialStateOf(stored.tr)).toEqual({
      trialId: ID,
      applied: true,
      treated: true,
    });
    // and back through the inputs the row is rebuilt from
    const inputs = horseDecisionRecordEntryInputs(list[0]!.entry)!;
    const again: PendingHorseDecisionRecord[] = [];
    noteHorseDecisionRecord(again, 'h1', inputs.core, inputs.node);
    expect(again[0]!.entry).toEqual(list[0]!.entry);
  });

  it('applied is what was ACTED on: a refused change, an unread verdict and an untreated hand store 0', () => {
    // treated, the screen refused the change: the Horse acted with the option as switched
    expect(kept(optionTrialReceiptOf(decision(true), BET, CHECK, false))[0]!.entry.tr).toEqual([
      `t-${ID}`,
      0,
      1,
    ]);
    // treated, a verdict could not be computed: nothing was flipped
    expect(kept(optionTrialReceiptOf(decision(true), null, null, true))[0]!.entry.tr).toEqual([
      `t-${ID}`,
      0,
      1,
    ]);
    // an untreated hand of the trial: in the trial, never flipped
    expect(kept(optionTrialReceiptOf(decision(false), BET, CHECK, false))[0]!.entry.tr).toEqual([
      `t-${ID}`,
      0,
      0,
    ]);
  });

  it('a decision looked at twice stores the receipt of the answer that was acted on', () => {
    const fast = optionTrialReceiptOf(decision(true), BET, BET, true);
    const deep = optionTrialReceiptOf(decision(true), BET, CHECK, false);
    // the second answer replaced the fast one, and the second look did NOT flip: acted unflipped
    expect(kept(trialReceiptAfterSecondLook(fast, deep, true))[0]!.entry.tr).toEqual([
      `t-${ID}`,
      0,
      1,
    ]);
    // the fast answer stood: its own state
    expect(kept(trialReceiptAfterSecondLook(fast, deep, false))[0]!.entry.tr).toEqual([
      `t-${ID}`,
      1,
      1,
    ]);
  });

  it('outside a trial nothing is stored and the record is what it was', () => {
    const none = kept(undefined);
    expect(none[0]!.entry).not.toHaveProperty('tr');
    expect(none[0]!.entry).toEqual({ o: 17, s: 3, a: 'check', r: 'reference' });
    // anything that is not a receipt or a stored state is no state (a record never guesses one)
    for (const junk of [
      null,
      'on',
      { trialId: 'nope', treated: true, applied: true },
      { trialId: ID, treated: 'yes', applied: true },
      { trialId: ID, treated: false, applied: true },
      [ID, 1, 1],
      [`t-${ID}`, 2, 1],
      [`t-${ID}`, 1, 0],
      [`t-${ID}`, 1],
    ])
      expect(kept(junk)[0]!.entry, JSON.stringify(junk)).not.toHaveProperty('tr');
    expect(horseDecisionTrialStateOf([ID, 1, 1])).toBeNull();
    expect(horseDecisionTrialStateOf(undefined)).toBeNull();
  });

  it("the stored text passes the row's no-card CHECK for every trial id; a bare id would not", () => {
    const hex = '0123456789abcdef';
    let bareRefused = 0;
    for (const a of hex)
      for (const b of hex) {
        const id = `${a}${b}1f3a52-6c1e-4b7a-9e55-2f0a8c4d9b11`;
        const receipt = optionTrialReceiptOf(decision(true, id), BET, CHECK, true);
        const row = rowOf(kept(receipt))!;
        const text = JSON.stringify(row.decisions);
        expect(text).toContain(`"t-${id}"`);
        expect(NO_CARD.test(text), id).toBe(false);
        if (NO_CARD.test(JSON.stringify([id]))) bareRefused++;
      }
    // not vacuous: a bare id is refused by the CHECK for 16 of the 256 two-character starts (2 to 9, then c or d)
    expect(bareRefused).toBe(16);
    const sql = readFileSync(
      join(
        HERE,
        '../../../supabase/migrations/20261214035854_every_horse_decision_keeps_its_record.sql'
      ),
      'utf8'
    );
    expect(sql).toContain(`CHECK (decisions::text !~ '"[2-9TJQKA][shdc]')`);
  });

  it('the table engine hands the acted receipt to the record, and Lightning says it has none', () => {
    const turns = readFileSync(join(HERE, 'ServerTableEngineTurns.ts'), 'utf8');
    const at = turns.indexOf('noteHorseDecisionRecord(');
    const call = turns.slice(at, turns.indexOf('const matchesUtilitySelection', at));
    expect(call).toMatch(/\btrial: pendingTrialReceipt,/);
    // the receipt handed over is the one kept after the second look, never the fast look's own
    expect(turns.indexOf('pendingTrialReceipt = trialReceiptAfterSecondLook(')).toBeGreaterThan(0);
    expect(turns.indexOf('pendingTrialReceipt = trialReceiptAfterSecondLook(')).toBeLessThan(at);
    const lightning = readFileSync(join(HERE, '../lightning/LightningHandHost.ts'), 'utf8');
    expect(lightning).toMatch(/\btrial: undefined,/);
  });
});
