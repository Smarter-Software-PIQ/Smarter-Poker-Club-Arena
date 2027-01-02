/**
 * The browser enters a tournament through the one registration RPC and never
 * writes a roster status of its own. (Kept from tickerRegistrationPredicate.test.ts;
 * the rest of that file pinned a roster read the starting-soon bar no longer makes.)
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

describe('tournament registration', () => {
  it('delegates entry to the authoritative RPC instead of writing another vocabulary', () => {
    const service = readFileSync(
      resolve(__dirname, '../../src/services/TournamentService.ts'),
      'utf8'
    );
    const start = service.indexOf('async registerPlayer(');
    const end = service.indexOf('async unregisterPlayer(', start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const registration = service.slice(start, end);
    expect(registration).toMatch(/\.rpc\(\s*'fn_register_for_tournament_request'/);
    expect(registration).not.toMatch(/\.from\(\s*'tournament_players'\s*\)\s*\.insert\(/);
  });
});
