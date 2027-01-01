/**
 * EngineTableCountAnomaly is two rules: a large loss after 15 minutes, any loss
 * after 40. They differ in the wait and in that one clause, never in a guard.
 *
 * Registry: docs/laws.d/tests-both-table-count-rules-have-the-same-guards.md
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import YAML from 'yaml';

type Rule = { alert?: string; expr: string; for?: string; labels?: Record<string, string> };
const doc = YAML.parse(
  readFileSync(resolve(__dirname, '../infra/monitoring/alert-rules.yml'), 'utf8')
) as { groups: { rules: Rule[] }[] };
const rules = doc.groups
  .flatMap((group) => group.rules)
  .filter((rule) => rule.alert === 'EngineTableCountAnomaly');
const clauses = (rule: Rule) =>
  rule.expr
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'));

it('a large loss waits 15 minutes and any loss 40, each under its own label', () => {
  expect(rules.map((rule) => [rule.labels?.loss, rule.for, rule.labels?.severity])).toEqual([
    ['at_least_12_tables', '15m', 'warning'],
    ['any_size', '40m', 'warning'],
  ]);
});

it('every comparison and guard of one is in the other, but for the last clause', () => {
  const [large, any] = rules.map(clauses);
  expect(any.slice(0, -1)).toEqual(large.slice(0, -1));
  expect(large.at(-1)).toMatch(/- poker_active_tables < 12$/);
  expect(any.at(-1)).toContain('loss="at_least_12_tables",alertstate="firing"');
});
