/**
 * EVERY RECOVERY EVENT THE ENGINE WRITES IS RECORDED (2026-12-24)
 *
 * engine_recovery_events has a CHECK listing the event names it takes. An
 * engine change that writes a new name without extending it loses the record
 * silently: the insert is refused, the engine logs it and carries on. That
 * happened in October (20261017010023, one name) and again in December, when
 * three names were being refused. This compares the whole engine with the
 * latest migration that defines the CHECK.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const MIGRATIONS = join(ROOT, 'supabase', 'migrations');
const SERVER = join(ROOT, 'server', 'src');

function admittedNames(): string[] {
  const definitions = readdirSync(MIGRATIONS)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .map((f) =>
      readFileSync(join(MIGRATIONS, f), 'utf8').match(
        /ADD CONSTRAINT engine_recovery_events_event_check\s+CHECK \(event = ANY \(ARRAY\[([\s\S]*?)\]/
      )
    )
    .filter((m) => m !== null);
  return [...definitions.at(-1)![1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
}

/** Every name in the source, and every call whose name could not be read. */
function writtenNames(source: string): { names: string[]; unread: string[] } {
  const names: string[] = [];
  const unread: string[] = [];
  for (const call of source.matchAll(/this\.recordRecoveryEvent\(\s*([^,]+),/g)) {
    const literal = call[1].match(/^'([a-z_]+)'$/);
    if (literal) names.push(literal[1]);
    else unread.push(call[0]);
  }
  for (const insert of source.matchAll(
    /from\('engine_recovery_events'\)\s*\.insert\(([\s\S]*?)\}\)/g
  ))
    for (const m of insert[1].matchAll(/\bevent: '([a-z_]+)'/g)) names.push(m[1]);
  return { names, unread };
}

const engine = readdirSync(SERVER, { recursive: true, encoding: 'utf8' })
  .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
  .map((f) => readFileSync(join(SERVER, f), 'utf8'))
  .join('\n');

describe('every recovery event the engine writes is recorded', () => {
  const { names, unread } = writtenNames(engine);

  it('names each event as a literal, so it can be read here', () => {
    expect(unread).toEqual([]);
    expect(names).toContain('watchdog_kill_rebuild');
    expect(names).toContain('prepared_hand_refused_and_redealt');
  });

  it('is admitted by the latest CHECK', () => {
    const admitted = new Set(admittedNames());
    expect([...new Set(names)].filter((name) => !admitted.has(name))).toEqual([]);
  });

  it('catches a name the CHECK does not list', () => {
    const planted = writtenNames("this.recordRecoveryEvent('a_new_event', detail);").names;
    expect(planted.filter((name) => !admittedNames().includes(name))).toEqual(['a_new_event']);
  });
});
