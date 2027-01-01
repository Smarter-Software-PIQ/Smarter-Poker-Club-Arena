/**
 * LAW: OPERATIONAL_SOURCE_INTAKE.DELIVERIES FK IS CONCURRENTLY INDEXED (2027-01-01)
 *
 * Registry: docs/laws.d/index-operational-source-intake-deliveries-fk.md
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { migrationTransactionShape } from '../scripts/ci/migration-transaction-shape.mjs';
import { undeclaredNotNullPredicates } from './helpers/partialIndexPredicates';

const MIGRATION_FILE =
  '20270101021451_index_operational_source_intake_deliveries_inbox_event_id.sql';
const MIGRATION_SQL = readFileSync(
  resolve(__dirname, '..', 'supabase/migrations', MIGRATION_FILE),
  'utf8'
);

describe('operational_source_intake.deliveries(inbox_event_id) concurrent FK index migration', () => {
  it('passes concurrent-preamble shape and nullable partial-index predicate guards', () => {
    const shape = migrationTransactionShape(MIGRATION_FILE, MIGRATION_SQL);
    expect(shape.ok ? 'installable' : shape.reason).toBe('installable');
    if (shape.ok) {
      expect(shape.indexes).toHaveLength(1);
      expect(shape.indexes[0]?.schema).toBe('operational_source_intake');
      expect(shape.indexes[0]?.name).toBe(
        'idx_operational_source_intake_deliveries_inbox_event_id'
      );
    }
    expect(undeclaredNotNullPredicates(MIGRATION_SQL)).toEqual([]);
    expect(MIGRATION_SQL).toContain('x.indisvalid');
  });
});
