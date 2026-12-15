import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const DIR = 'supabase/migrations';
const WAVE5_VERSION = '20261215144351';

describe('Wave 5 autovacuum, idle_in_transaction_session_timeout, and cron work_mem stay intact', () => {
  it('keeps browser role idle_in_transaction_session_timeout enabled and never resets it to 0', () => {
    const files = readdirSync(DIR)
      .filter((f) => f.endsWith('.sql') && f.slice(0, 14) >= WAVE5_VERSION)
      .sort()
      .map((file) => ({ file, sql: readFileSync(join(DIR, file), 'utf8') }));

    const anchor = files.find((m) => m.file.startsWith(WAVE5_VERSION));
    expect(anchor, 'Wave 5 migration must exist').toBeDefined();
    expect(anchor!.sql).toContain(
      "ALTER ROLE authenticated SET idle_in_transaction_session_timeout = '60s'"
    );
    expect(anchor!.sql).toContain(
      "ALTER ROLE anon SET idle_in_transaction_session_timeout = '30s'"
    );
    expect(anchor!.sql).toContain('autovacuum_vacuum_scale_factor = 0.02');
    expect(anchor!.sql).toContain("SET work_mem = '64MB'");
    expect(anchor!.sql).toContain('fn_ca_declare_guard_redefinition');

    for (const mig of files) {
      const codeOnly = mig.sql.replace(/--[^\n]*/g, '');
      expect(
        codeOnly,
        `${mig.file} must not disable idle_in_transaction_session_timeout for authenticated or anon`
      ).not.toMatch(
        /ALTER\s+ROLE\s+(?:authenticated|anon)\s+(?:SET\s+idle_in_transaction_session_timeout\s*=\s*'?0'?|RESET\s+idle_in_transaction_session_timeout)/i
      );
    }
  });
});
