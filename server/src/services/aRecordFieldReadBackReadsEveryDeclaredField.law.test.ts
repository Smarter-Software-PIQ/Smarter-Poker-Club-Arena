/**
 * LAW: the live read-back of the decision record (scripts/ops/horse-decision-record-readback.mjs) reads every field
 * the record declares, and fails when a field declared "always" is stored on no decision (harden24, 2026-12-20).
 *
 * Why: #13692 and #13676 added record fields that were dropped at the row step and stored on 0 of 101,348 records for
 * two days; every check ran on the entry in memory and nobody read the table on the live build. The read-back is
 * the step that would have seen it the first hour: run on the build of Dec 20 1:00 PM (before #13805) it prints
 * "VERDICT=FAIL (stored on 0 decisions: or, w)" and exits 11; on the build of 7:00 PM (with #13805) PASS, 95,110 of
 * 95,110 decisions carry or and w. This law keeps the script tied to the source:
 *   A  the script reads its field list from the record source, and that list is exactly the declared entry fields
 *      (HORSE_DECISION_RECORD_FIELD_PRESENCE is mapped over every key of the entry, so a new field must be classed);
 *   B  its verdicts: an "always" field at 0 is FAIL (11), under 99% WATCH (10), too few decisions 14, else PASS (0);
 *   C  its SQL is one read-only SELECT that returns counts only (no record, hand id or player leaves the database).
 *   D  (inputs24, 2026-12-21) the same read counts the hands dealt with no record and, of those, the hands where a Horse
 *      seat acted (not forced, not a return): "hands with a Horse decision and no record" is a record defect and is
 *      at least WATCH (10). Dec 21 8:13-9:13 AM Chicago: 14 hands without a record, 0 with a Horse decision (heads-up
 *      walks); a hand id is used only to join the two tables inside the database, never returned.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  HORSE_DECISION_RECORD_ENTRY_FIELDS,
  HORSE_DECISION_RECORD_FIELD_PRESENCE,
} from '../engine/HorseDecisionRecord.js';

type Field = { field: string; presence: string };
// a plain .mjs ops script with no type declarations: loaded through a path the type checker does not follow
const READBACK: string = '../../../scripts/ops/horse-decision-record-readback.mjs';
const { buildSql, declaredFields, judge, RECORD_SOURCE, VAGUE_MAX_RATE, VAGUE_SQL } = (await import(
  READBACK
)) as {
  buildSql: (fields: Field[], sinceMs: number, untilMs: number) => string;
  declaredFields: (source: string) => Field[];
  judge: (
    fields: Field[],
    counts: unknown,
    opts?: { min?: number; expectTc?: boolean }
  ) => { verdict: string; exit: number };
  RECORD_SOURCE: string;
  VAGUE_MAX_RATE: number;
  VAGUE_SQL: string;
};

const source = readFileSync(resolve(__dirname, '../../..', RECORD_SOURCE), 'utf8');
const fields = declaredFields(source) as Field[];

describe('the record-field read-back reads every declared field', () => {
  it('A: the script reads exactly the declared fields, each with its class', () => {
    expect(fields.map((f) => f.field).sort()).toEqual(
      [...HORSE_DECISION_RECORD_ENTRY_FIELDS].sort()
    );
    for (const f of fields)
      expect(f.presence).toBe(
        HORSE_DECISION_RECORD_FIELD_PRESENCE[
          f.field as keyof typeof HORSE_DECISION_RECORD_FIELD_PRESENCE
        ]
      );
    expect(
      fields
        .filter((f) => f.presence === 'always')
        .map((f) => f.field)
        .sort()
    ).toEqual(['a', 'o', 'or', 'r', 's', 'w']);
  });

  it('B: FAIL on a field at 0 (the Dec 19-20 build), WATCH under 99%, TOO FEW under the minimum, else PASS', () => {
    const all = (n: number, over: Record<string, number> = {}) =>
      Object.fromEntries(
        fields.map((f) => [f.field, over[f.field] ?? (f.presence === 'always' ? n : 0)])
      );
    // the build of Dec 20 1:00 PM (before #13805): or and w on no decision
    const dec20 = judge(fields, {
      hands: 1362,
      decisions: 12000,
      fields: all(12000, { or: 0, w: 0 }),
    });
    expect([dec20.verdict, dec20.exit]).toEqual(['FAIL', 11]);
    expect(judge(fields, { hands: 9379, decisions: 95110, fields: all(95110) }).exit).toBe(0);
    expect(
      judge(fields, { hands: 900, decisions: 9000, fields: all(9000, { w: 8800 }) }).exit
    ).toBe(10);
    expect(judge(fields, { hands: 10, decisions: 80, fields: all(80) }).exit).toBe(14);
  });

  it('D: hands with a Horse decision and no record are counted and are never PASS', () => {
    const sql = buildSql(
      fields,
      Date.parse('2026-12-21T14:13:00Z'),
      Date.parse('2026-12-21T15:13:00Z')
    ) as string;
    expect(sql).toContain("'unrecorded'");
    expect(sql).toContain("'with_horse_decision'");
    expect(sql).toContain(
      'NOT EXISTS (SELECT 1 FROM public.ca_horse_decision_records r WHERE r.hand_id = h.id)'
    );
    expect(sql).toMatch(/p\.is_horse AND coalesce\(a->>'origin', ''\) <> 'forced'/);
    const all = Object.fromEntries(fields.map((f) => [f.field, 50_000]));
    const base = { hands: 3594, decisions: 50_000, fields: all };
    // Dec 21 8:13-9:13 AM Chicago: 14 heads-up walks, no Horse decision among them: PASS
    const walks = judge(fields, {
      ...base,
      unrecorded: { hands: 14, with_horse_decision: 0 },
    }) as unknown as {
      exit: number;
      unrecorded: { hands: number; withHorseDecision: number } | null;
    };
    expect(walks.exit).toBe(0);
    expect(walks.unrecorded).toEqual({ hands: 14, withHorseDecision: 0 });
    const lost = judge(fields, { ...base, unrecorded: { hands: 15, with_horse_decision: 1 } }) as {
      verdict: string;
      exit: number;
    };
    expect(lost.exit).toBe(10);
    expect(lost.verdict).toBe('WATCH');
    // an older read without the count is not judged on it
    expect(
      (judge(fields, base) as unknown as { unrecorded: unknown; exit: number }).unrecorded
    ).toBeNull();
  });

  it('E: a release whose records leave the deciding branch unnamed above the limit FAILS', () => {
    expect(VAGUE_MAX_RATE).toBeLessThanOrEqual(0.02);
    expect(buildSql(fields, 0, 1000)).toContain(`AND ${VAGUE_SQL}), 'fields'`);
    // a node that runs many rules is not a name
    expect(VAGUE_SQL).toContain("'node:wager_rules'");
    expect(VAGUE_SQL).toContain("NOT x ? 'b' OR (x ? 'ba' AND NOT (x->>'a' = 'all_in'");
    const all = Object.fromEntries(fields.map((f) => [f.field, 10_000]));
    const at = (vague: number) =>
      judge(fields, { hands: 900, decisions: 10_000, fields: all, vague });
    // Dec 19-22 2026, before the codes: "reference" or the bare preflop range play on most decisions
    expect([at(8000).verdict, at(8000).exit]).toEqual(['FAIL', 11]);
    expect(at(201).exit).toBe(11);
    expect(at(200).exit).toBe(0);
  });

  it('C: one SELECT, counts only', () => {
    const sql = buildSql(
      fields,
      Date.parse('2026-12-21T01:00:40Z'),
      Date.parse('2026-12-21T02:00:00Z')
    ) as string;
    expect(
      sql.startsWith(
        'WITH r AS (SELECT decisions, tournament FROM public.ca_horse_decision_records'
      )
    ).toBe(true);
    expect(sql).not.toMatch(/\b(INSERT|UPDATE|DELETE|DROP|ALTER|user_id)\b/i);
    // a hand id only joins the record table to the hand table inside the database (D); it is never selected
    expect(sql.replace(/r\.hand_id = h\.id/g, '')).not.toMatch(/\bhand_id\b/i);
    expect(sql).toMatch(/SELECT json_build_object\('hands'/);
  });

  it('E: the tournament context (tc) is read on tournament decisions alone, and judged only when the release carries it', () => {
    const sql = buildSql(
      fields,
      Date.parse('2026-12-21T01:00:40Z'),
      Date.parse('2026-12-21T02:00:00Z')
    ) as string;
    expect(sql).toMatch(
      /'tournament_context', \(SELECT json_build_object\('decisions', count\(\*\), 'tc'/
    );
    expect(sql).toMatch(/WHERE r\.tournament AND x \? 'o'\)/);
    const base = {
      hands: 900,
      decisions: 5000,
      cut: 0,
      vague: 0,
      fields: Object.fromEntries(fields.map((f) => [f.field, 5000])),
    };
    const tc = (t: Record<string, number>) => ({ ...base, tournament_context: t });
    const none = tc({ decisions: 2000, tc: 0, block: 0, ref: 0, left_out: 0, inexact: 0 });
    // an engine older than the field: reported, never failed, unless the caller says the release carries it
    expect(judge(fields, none).exit).toBe(0);
    expect(judge(fields, none, { expectTc: true })).toMatchObject({ verdict: 'FAIL', exit: 11 });
    const full = tc({ decisions: 2000, tc: 2000, block: 700, ref: 1300, left_out: 0, inexact: 0 });
    expect(judge(fields, full, { expectTc: true })).toMatchObject({ verdict: 'PASS', exit: 0 });
    const lossy = tc({
      decisions: 2000,
      tc: 2000,
      block: 600,
      ref: 1300,
      left_out: 100,
      inexact: 0,
    });
    expect(judge(fields, lossy, { expectTc: true })).toMatchObject({ verdict: 'WATCH', exit: 10 });
    const partial = tc({
      decisions: 2000,
      tc: 1500,
      block: 500,
      ref: 1000,
      left_out: 0,
      inexact: 0,
    });
    expect(judge(fields, partial, { expectTc: true })).toMatchObject({
      verdict: 'WATCH',
      exit: 10,
    });
    // too few tournament decisions: not judged yet, never a FAIL
    const few = tc({ decisions: 20, tc: 0, block: 0, ref: 0, left_out: 0, inexact: 0 });
    expect(judge(fields, few, { expectTc: true }).exit).toBe(0);
  });
});
