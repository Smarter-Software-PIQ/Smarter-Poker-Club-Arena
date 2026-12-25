import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { horseJournalStoppedWriters } from '../HorseDecisionJournal.js';

const repo = (file: string) => readFileSync(join(process.cwd(), '..', file), 'utf8');

describe('a stopped Horse decision journal is counted and raises an alarm', () => {
  it('counts every writer that is not capturing', () => {
    // Production, 2026-12-24 23:18Z.
    expect(
      horseJournalStoppedWriters({
        mode: 'failed',
        publishers: { total: 4, byMode: { failed: 1, paused: 3 } },
      })
    ).toBe(4);
    expect(
      horseJournalStoppedWriters({
        mode: 'paused',
        publishers: { total: 4, byMode: { ready: 1, paused: 3 } },
      })
    ).toBe(3);
    expect(
      horseJournalStoppedWriters({ mode: 'ready', publishers: { total: 4, byMode: { ready: 4 } } })
    ).toBe(0);
    expect(horseJournalStoppedWriters({ mode: 'failed' })).toBe(1);
    expect(horseJournalStoppedWriters({ mode: 'ready' })).toBe(0);
    expect(horseJournalStoppedWriters(null)).toBe(0);
  });

  it('is published on every scrape and read by the alarm', () => {
    expect(repo('server/src/GameServer.ts')).toContain(
      'horseJournalWritersStopped.set(horseJournalStoppedWriters(horseDecisionJournalHealth()));'
    );
    expect(repo('infra/monitoring/alert-rules.yml')).toContain(
      'expr: avg_over_time(poker_horse_journal_writers_stopped[15m]) >= 0.5'
    );
  });
});
