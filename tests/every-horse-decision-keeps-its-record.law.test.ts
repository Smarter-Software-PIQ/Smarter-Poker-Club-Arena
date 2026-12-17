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
      // the definition (the table name constant)
      'server/src/engine/HorseDecisionRecord.ts',
      // the one writer (comment; it writes through the constant)
      'server/src/services/HorseDecisionRecords.ts',
      // the hand save that calls the writer (comment only)
      'server/src/services/supabase/handHistory.ts',
    ]);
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
    ])
      expect(sliceEnclosingBlock(writer, 'handsWritten: 0,')).toContain(`${field}:`);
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
