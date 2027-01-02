import { readFileSync, readdirSync } from 'node:fs';
import { expect, it } from 'vitest';

/**
 * LAW: the blocks rehearsed for the five files are the blocks that move 65 people's chips (2027-01-02).
 *
 * They can only run for real once. Their rehearsal runs copies with production's own functions; a copy
 * that drifts proves nothing. One file for all 65 was refused at its 8 seconds every time and was taken off main.
 */
const DIR = 'supabase/migrations';
const files = readdirSync(DIR)
  .filter((name) => /_former_agents_hold_their_own_chips_again_\w+_of_five\.sql$/.test(name))
  .sort();
const rehearsal = readFileSync(
  'scripts/dev/rehearsals/former_agents_hold_their_own_chips_again_in_five.verify.sql',
  'utf8'
);
const read = files.map((name) => {
  const text = readFileSync(`${DIR}/${name}`, 'utf8');
  const block = text.slice(
    text.indexOf('DO $settle$'),
    text.lastIndexOf('$settle$;') + '$settle$;'.length
  );
  return { text, block, cases: casesOf(block) };
});
function casesOf(block: string) {
  return JSON.parse(block.match(/c_cases constant jsonb := '([^']*)'::jsonb/)![1]) as [
    string,
    string,
    number,
  ][];
}
const cents = (cases: [string, string, number][]) =>
  cases.reduce((sum, [, , amount]) => sum + Math.round(amount * 100), 0);
// The 65 balances as they were read from production and first approved, in the one file that never installed.
const approved = JSON.parse(
  readFileSync('tests/fixtures/stranded-agent-wallets-20270102.json', 'utf8')
) as [string, string, number][];

it('rehearses the exact blocks the five files install', () => {
  expect(files).toHaveLength(5);
  read.forEach(({ block }, i) => expect(rehearsal).toContain(`$mig${i + 1}$${block}$mig${i + 1}$`));
});

it('each file names its thirteen people and its exact total', () => {
  for (const { text, block, cases } of read) {
    expect(cases).toHaveLength(13);
    expect(block).toContain(`c_total constant numeric := ${(cents(cases) / 100).toFixed(2)};`);
    const header = text.slice(0, text.indexOf('BEGIN;'));
    for (const [club, user, amount] of cases) {
      expect(header).toContain(amount.toFixed(2));
      expect(header).toContain(`former-agent-wallet:stranded-20270102:${club}:${user}`);
    }
  }
});

it('together they are the same 65 people and 46,179.32, each once, and the one file is gone', () => {
  const all = read.flatMap(({ cases }) => cases);
  const key = ([club, user, amount]: [string, string, number]) => `${club} ${user} ${amount}`;
  expect(new Set(all.map(([club, user]) => `${club} ${user}`)).size).toBe(65);
  expect(cents(all)).toBe(4_617_932);
  expect(all.map(key).sort()).toEqual(approved.map(key).sort());
  // It is off main: a merged file that cannot install holds every newer one.
  expect(readdirSync(DIR).filter((name) => name.startsWith('20270102113002'))).toEqual([]);
});
