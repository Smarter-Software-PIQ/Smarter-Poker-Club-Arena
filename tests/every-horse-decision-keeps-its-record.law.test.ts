/**
 * LAW: every Horse decision keeps its record (2026-12-13, PLO lead-20 worker evidence20).
 * Migration 20261214035854 creates public.ca_horse_decision_records: one row per committed hand with a Horse
 * decision (each accepted Horse decision's ordinal, seat, action words, deciding route, option receipts and priced
 * EVs). This law pins that the table is a new empty table touching no hot table (no ALTER of an existing relation, no
 * foreign key, no trigger), one transaction, no column that can hold a card or a person and a CHECK that refuses any
 * string starting with a card, service-role insert and read only with RLS and no policy, a bounded retention prune
 * with one 30-day window for every hand, and one writer. docs/laws.d/tests-every-horse-decision-keeps-its-record.md
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { sliceEnclosingBlock } from './helpers/sourceWindow';

const ROOT = resolve(__dirname, '..');
const MIG = readFileSync(
  resolve(ROOT, 'supabase/migrations/20261214035854_every_horse_decision_keeps_its_record.sql'),
  'utf8'
);
const code = MIG.split('\n')
  .filter((l) => !l.trimStart().startsWith('--'))
  .join('\n');
const TABLE = 'ca_horse_decision_records';

describe('every Horse decision keeps its record: the table', () => {
  it('is one transaction that creates one new table and alters nothing that exists', () => {
    expect(code.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(code.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(code).toContain("SET LOCAL lock_timeout = '1s';");
    expect(code.match(/CREATE TABLE /g)).toHaveLength(1);
    expect(code).toMatch(/CREATE TABLE public\.ca_horse_decision_records \(/);
    expect(code).not.toMatch(/ALTER TABLE (?!public\.ca_horse_decision_records )/);
    expect(code).not.toMatch(/\bREFERENCES\b|CREATE TRIGGER|CREATE POLICY|ALTER FUNCTION|DROP /i);
    // the only indexes are on the new table
    for (const m of code.matchAll(/CREATE INDEX \w+\s+ON ([\w.]+)/g))
      expect(m[1]).toBe(`public.${TABLE}`);
    expect(MIG).toMatch(/^-- @live-proof: .*ca_horse_decision_records/m);
  });

  it('has no column that can hold a card or a person, and refuses a card in the record', () => {
    const cols = /CREATE TABLE public\.ca_horse_decision_records \(([\s\S]*?)\n\);/.exec(code)![1];
    const names = cols
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => /^[a-z_]+\s+(uuid|text|boolean|numeric|jsonb|timestamptz)/.test(l))
      .map((l) => l.split(/\s+/)[0]);
    expect(names).toEqual([
      'hand_id',
      'played_at',
      'has_human',
      'tournament',
      'game_variant',
      'big_blind',
      'decisions',
      'recorded_at',
    ]);
    expect(names.join(' ')).not.toMatch(/user|player|card|hole|seat/i);
    expect(cols).toContain(`CHECK (decisions::text !~ '"[2-9TJQKA][shdc]')`);
    expect(cols).toContain('jsonb_array_length(decisions) BETWEEN 1 AND 400');
    expect(cols).toContain('octet_length(decisions::text) <= 65536');
    expect(cols).toContain('PRIMARY KEY (hand_id)');
  });

  it('is service-role insert and read only, with RLS and no policy', () => {
    expect(code).toContain(`ALTER TABLE public.${TABLE} ENABLE ROW LEVEL SECURITY;`);
    expect(code).toContain(
      `REVOKE ALL ON TABLE public.${TABLE} FROM PUBLIC, anon, authenticated, service_role;`
    );
    expect(code).toContain(`GRANT SELECT, INSERT ON TABLE public.${TABLE} TO service_role;`);
    expect(code.match(/\bGRANT\b/g)).toHaveLength(1);
  });

  it('is pruned on ONE window for every hand (never tiered by whether a person was seated), bounded, by a function no client can call', () => {
    expect(code).toContain(
      'CREATE FUNCTION smarter_private.prune_horse_decision_records(p_limit integer)'
    );
    const fn = code.slice(
      code.indexOf('CREATE FUNCTION smarter_private.prune_horse_decision_records'),
      code.indexOf(
        '$function$;',
        code.indexOf('CREATE FUNCTION smarter_private.prune_horse_decision_records')
      )
    );
    expect(fn).toContain("WHERE played_at < now() - interval '30 days'");
    expect(fn).not.toMatch(/has_human|is_horse|horse_retention_days/);
    expect(code).not.toMatch(/CREATE INDEX[^;]*WHERE/);
    expect(code).toContain('greatest(least(coalesce(p_limit, 0), 50000), 1)');
    expect(code).toContain(
      'REVOKE ALL ON FUNCTION smarter_private.prune_horse_decision_records(integer)\n  FROM PUBLIC, anon, authenticated, service_role;'
    );
    expect(code).toMatch(/cron\.schedule\(\s*'horse-decision-records-prune'/);
  });

  it('has one writer and no other code that names it', () => {
    const r = spawnSync(
      'git',
      ['grep', '-l', '-F', TABLE, '--', 'src', 'supabase/functions', 'server/src', 'scripts/ops'],
      { cwd: ROOT, encoding: 'utf8' }
    );
    const files = r.stdout
      .split('\n')
      .filter(Boolean)
      .filter((f) => !/\.test\.ts$/.test(f))
      .sort();
    expect(files).toEqual([
      // the hourly latency read (2026-12-20, slow24): READ ONLY, one SELECT of counts through the read-only session
      'scripts/ops/horse-decision-latency-by-hour.mjs',
      // the live read-back (2026-12-20, harden24): READ ONLY, one SELECT of counts through the read-only session
      'scripts/ops/horse-decision-record-readback.mjs',
      // the first-decision read of the shared memory (2026-12-27, shm-verify): READ ONLY, one SELECT a slice through the
      // read-only session; rows keyed by a salted hash, counts only
      'scripts/ops/horse-first-decision-knowledge.mjs',
      // the daily opponent-memory read per game (2026-12-23, memory27): READ ONLY, one SELECT of counts through the read-only session
      'scripts/ops/horse-opponent-memory-by-game.mjs',
      // the daily opponent-memory read (2026-12-22, membug25): READ ONLY, one SELECT of counts through the read-only session
      'scripts/ops/horse-opponent-memory-continuity.mjs',
      // the option guard replay's pull of the job hands' records (2026-12-21, inputs24): READ ONLY, through the bounded
      // read-only reader (BEGIN READ ONLY), seats and counts only
      'scripts/ops/horse-option-guard-replay.sh',
      // the fit pull of the sat-out seat fold share (2026-12-25, seat37): READ ONLY, one SELECT a page through the
      // measured-table pull's read-only session (horse-measured-table-pull.mjs); seats, counts and public actions only
      'scripts/ops/sat-out-seat-fold-share-fit.mjs',
      // the definition (the table name constant)
      'server/src/engine/HorseDecisionRecord.ts',
      // the one writer (comment; it writes through the constant)
      'server/src/services/HorseDecisionRecords.ts',
      // the hand save that calls the writer (comment only)
      'server/src/services/supabase/handHistory.ts',
    ]);
    for (const reader of [
      'scripts/ops/horse-decision-record-readback.mjs',
      'scripts/ops/horse-decision-latency-by-hour.mjs',
      'scripts/ops/horse-opponent-memory-continuity.mjs',
      'scripts/ops/horse-opponent-memory-by-game.mjs',
      'scripts/ops/horse-first-decision-knowledge.mjs',
    ]) {
      const readback = readFileSync(resolve(ROOT, reader), 'utf8');
      expect(readback).toContain('queryReadOnly');
      expect(readback).not.toMatch(
        /\b(INSERT|UPDATE|DELETE|UPSERT)\b|\.(insert|update|delete|upsert)\(/
      );
    }
    const guard = readFileSync(resolve(ROOT, 'scripts/ops/horse-option-guard-replay.sh'), 'utf8');
    expect(guard).toContain('-c "BEGIN READ ONLY"');
    expect(guard).not.toMatch(/\b(INSERT|UPDATE|DELETE|UPSERT)\b/);
    // the writer's disk spill (2026-12-18) stores opaque rows and does not name the table
    expect(files).not.toContain('server/src/services/HorseDecisionRecordsSpill.ts');
    const writer = readFileSync(
      resolve(ROOT, 'server/src/services/HorseDecisionRecords.ts'),
      'utf8'
    );
    expect(writer).toContain('.from(HORSE_DECISION_RECORDS_TABLE)');
    expect(writer).toContain(".upsert(row, { onConflict: 'hand_id', ignoreDuplicates: true })");
    expect(writer).not.toMatch(/\.(update|delete|select)\(/);
  });

  // 2026-12-17: the writer shed 23 to 35% of the 8 PM and 9 PM hours for three evenings and nothing outside the
  // engine could see it (the gap was found by counting rows against hands).
  it('publishes the writer tally (kept, shed, failed, timed out) on the public health payload', () => {
    const gs = readFileSync(resolve(ROOT, 'server/src/GameServer.ts'), 'utf8');
    expect(gs).toMatch(
      /import \{ horseDecisionRecordsTally \} from '\.\/services\/HorseDecisionRecords\.js';/
    );
    // In the same object as the other published Horse health fields.
    const near = sliceEnclosingBlock(gs, 'horseDecisionRecords: horseDecisionRecordsTally(),');
    expect(near).toContain('horseHandReceipts: horseHandReceiptsSnapshot(),');
    expect(near).toContain('horseUpgradeManifest: computeHorseUpgradeActivationManifest(),');
    const writer = readFileSync(
      resolve(ROOT, 'server/src/services/HorseDecisionRecords.ts'),
      'utf8'
    );
    for (const field of [
      'handsWritten',
      'decisionsWritten',
      'writesFailed',
      'writesTimedOut',
      'shedInFlight',
      'shedPerMinute',
      'shedResting',
      'lastError',
      // 2026-12-18: a hand the writer cannot send is held and written late; what waited, what was written late and
      // what was really lost are each published.
      'handsWrittenLate',
      'restSteps',
      'heldResting',
      'heldPerMinute',
      'heldInFlight',
      'heldPeak',
      'lostOverflow',
      'lostRefused',
      'lostSpill',
    ])
      expect(sliceEnclosingBlock(writer, 'handsWritten: 0,')).toContain(`${field}:`);
    // what is held right now, and since when: a reader that counts rows against hands waits for `held` 0
    const published = sliceEnclosingBlock(writer, 'held: heldRows(),');
    for (const field of [
      'held:',
      'heldInMemory:',
      'heldOnDisk:',
      'oldestHeldPlayedAt:',
      'resting:',
    ])
      expect(published).toContain(field);
  });

  // 2026-12-18 (writer23): on December 17, 351 of 38,809 hands lost their record while the writer rested after
  // three writes timed out together (rest 60 -> 120 -> 240 s, every hand in it dropped untried).
  it('holds a hand it cannot send and never chooses what to hold or drop by who sat in the hand', () => {
    const writer = readFileSync(
      resolve(ROOT, 'server/src/services/HorseDecisionRecords.ts'),
      'utf8'
    );
    const spill = readFileSync(
      resolve(ROOT, 'server/src/services/HorseDecisionRecordsSpill.ts'),
      'utf8'
    );
    // a loss has three causes and no other; a ceiling and a rest are not among them
    expect(writer).toContain("type LostCause = 'overflow' | 'write_failed' | 'spill_failed';");
    expect(writer).not.toMatch(/noteLost\('(?:per_minute|in_flight|resting)'/);
    // one stall, one rest step: only a failure of a write sent after the last step steps the rest
    expect(writer.match(/\bstall \+= 1;/g)).toHaveLength(1);
    expect(writer).toContain('if (!dataRefusal && sentUnder === stall) {');
    expect(sliceEnclosingBlock(writer, 'stall += 1;')).toContain(
      'restUntil = Date.now() + restMs;'
    );
    expect(writer.match(/restUntil = Date\.now\(\) \+ restMs;/g)).toHaveLength(1);
    // the hold reads nothing about a row but its arrival order; the spill stores opaque rows and never names the table
    for (const src of [writer, spill]) expect(src).not.toMatch(/hasHuman|has_human|is_horse/);
    expect(spill).not.toContain(TABLE);
    // late rows keep the hand's own time: the writer never sets or rewrites played_at
    expect(writer).not.toMatch(/played_at\s*[:=][^=]/);
    // the bounds, as documented
    for (const [name, value] of [
      ['HORSE_DECISION_RECORDS_HOLD_HEAD_MAX', '2_048'],
      ['HORSE_DECISION_RECORDS_HOLD_MEMORY_MAX', '4_096'],
      ['HORSE_DECISION_RECORDS_SPILL_ROWS_MAX', '32_768'],
      ['HORSE_DECISION_RECORDS_DRAIN_IN_FLIGHT_MAX', '4'],
    ])
      expect(writer).toContain(`export const ${name} = ${value};`);
  });

  it('bounds storage by the one retention, never by a ceiling under the busiest measured minute', () => {
    const writer = readFileSync(
      resolve(ROOT, 'server/src/services/HorseDecisionRecords.ts'),
      'utf8'
    );
    const ceiling = Number(
      /export const HORSE_DECISION_RECORDS_PER_MINUTE_MAX = (\d+);/.exec(writer)?.[1]
    );
    // hand_history, seven days to 2026-12-17 06:00 CST: 229 hands in the busiest 60 seconds.
    expect(ceiling).toBeGreaterThanOrEqual(Math.ceil(229 * 1.25));
    // The writer never looks at who was seated to decide what to keep.
    expect(writer).not.toMatch(/hasHuman|has_human|isHorse\b.*shed/);
  });
});
