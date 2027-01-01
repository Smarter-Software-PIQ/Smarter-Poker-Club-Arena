/**
 * EngineMainThreadFull is a warning for the agents. It is never put on the
 * owner route, and CI runs its replay of December 31.
 *
 * Registry: docs/laws.d/tests-the-full-main-thread-stays-with-the-agents.md
 */
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';

const root = resolve(__dirname, '..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');
const NAME = 'EngineMainThreadFull';

it('the alert for a full main thread is a warning, and no migration maps it to the owner', () => {
  const rules = read('infra/monitoring/alert-rules.yml');
  const rule = rules.split('- alert: ').find((text) => text.startsWith(`${NAME}\n`));
  expect(rule).toMatch(/severity: warning\n/);
  expect(rule).not.toMatch(/page: /);
  const mappings = readdirSync(resolve(root, 'supabase/migrations'))
    .filter((file) => file.endsWith('.sql'))
    .map((file) => read(`supabase/migrations/${file}`))
    .filter((sql) => sql.includes('fn_ca_owner_page_kind('));
  expect(mappings.length).toBeGreaterThan(0);
  for (const sql of mappings) expect(sql.includes(NAME)).toBe(false);
});

it('the replay of December 31 runs in CI', () => {
  expect(read('scripts/ci/test-fleet-throughput.sh')).toContain(
    '\n  engine-main-thread-full.test.yml\n'
  );
  expect(read('tests/monitoring/engine-main-thread-full.test.yml')).toContain('December 31');
});
