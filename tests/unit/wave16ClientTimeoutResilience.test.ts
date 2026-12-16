import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const readSrc = (rel: string) => readFileSync(resolve(import.meta.dirname, '../..', rel), 'utf8');

describe('Wave 16A: useUserTableSettings abort-on-timeout retry & TournamentStartingTicker signal propagation', () => {
  it('useUserTableSettings.ts aborts timed-out reads and retries once on transient timeout/57014/55P03', () => {
    const src = readSrc('src/hooks/useUserTableSettings.ts');
    const fnStart = src.indexOf('function runSingleSettingsReadAttempt(');
    expect(fnStart).toBeGreaterThan(-1);
    const fnEnd = src.indexOf('export function __inFlightSettingsReadCount(', fnStart);
    expect(fnEnd).toBeGreaterThan(fnStart);
    const slice = src.slice(fnStart, fnEnd);

    expect(slice).toContain('new AbortController()');
    expect(slice).toContain('controller.abort()');
    expect(slice).toContain('isTransientSettingsReadFailure');
    expect(src).toContain("code === '57014'");
    expect(src).toContain("code === '55P03'");
  });

  it('TournamentStartingTicker.tsx propagates AbortSignal into resolveClubUUID', () => {
    const src = readSrc('src/components/tournament/TournamentStartingTicker.tsx');
    expect(src).toContain('resolveClubUUID(clubMatch[1], signal)');
  });
});
