import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildEmbedProbeHeaders } from '../../scripts/ops/postgrest-embed-smoke.mjs';
import { isBenignResizeObserverMessage } from '../../src/utils/errorReporter';

const readSrc = (rel: string) => readFileSync(resolve(import.meta.dirname, '../..', rel), 'utf8');

describe('Wave 18A: postgrest-embed-smoke auth headers, slow-load telemetry, abort safety, and ResizeObserver parity', () => {
  it('buildEmbedProbeHeaders omits Authorization Bearer for sb_secret_ and sb_publishable_ keys', () => {
    const secretHeaders = buildEmbedProbeHeaders('sb_secret_example_non_jwt_key');
    expect(secretHeaders.apikey).toBe('sb_secret_example_non_jwt_key');
    expect(secretHeaders).not.toHaveProperty('Authorization');

    const publishableHeaders = buildEmbedProbeHeaders('sb_publishable_example_non_jwt_key');
    expect(publishableHeaders.apikey).toBe('sb_publishable_example_non_jwt_key');
    expect(publishableHeaders).not.toHaveProperty('Authorization');

    const legacyJwtHeaders = buildEmbedProbeHeaders('eyJhbGciOiJIUzI1NiJ9.payload.sig');
    expect(legacyJwtHeaders.apikey).toBe('eyJhbGciOiJIUzI1NiJ9.payload.sig');
    expect(legacyJwtHeaders.Authorization).toBe('Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig');
  });

  it('isBenignResizeObserverMessage matches both spec notifications and rejects real errors', () => {
    expect(
      isBenignResizeObserverMessage('ResizeObserver loop completed with undelivered notifications.')
    ).toBe(true);
    expect(isBenignResizeObserverMessage('ResizeObserver loop limit exceeded')).toBe(true);
    expect(isBenignResizeObserverMessage('TypeError: Cannot read properties of undefined')).toBe(
      false
    );
    expect(isBenignResizeObserverMessage('')).toBe(false);
    expect(isBenignResizeObserverMessage(null)).toBe(false);
  });

  it('HorseBugReporter.ts and main.tsx both filter ResizeObserver noise using || fallback for empty ErrorEvent.message', () => {
    const mainSrc = readSrc('src/main.tsx');
    expect(mainSrc).toContain('isBenignResizeObserverMessage(msg)');
    expect(mainSrc).not.toContain('event.message ?? (event.error');

    const horseBugSrc = readSrc('src/services/HorseBugReporter.ts');
    expect(horseBugSrc).toContain('isBenignResizeObserverMessage(msg)');
    expect(horseBugSrc).toContain(
      "const msg = event.message || safeReason(event.error, 'message');"
    );
  });

  it('clubIdResolver.ts suppresses reportError and console.warn when caller AbortSignal is aborted', () => {
    const src = readSrc('src/utils/clubIdResolver.ts');
    const matches = src.match(/if \(signal\?\.aborted\) return clubIdParam;/g) ?? [];
    expect(matches.length).toBeGreaterThanOrEqual(3);
  });

  it('ClubMemberManagement.tsx passes AbortSignal to resolveClubUUID and reports slow loads', () => {
    const src = readSrc('src/components/admin/ClubMemberManagement.tsx');
    expect(src).toContain('await resolveClubUUID(clubId, signal)');
    expect(src).toContain("reportSlowLoadIfNeeded('ClubMemberManagement.loadMembers'");
  });

  it('ClubHomePage.tsx starts loadStartedAtMs at the top of loadClubData before clubs/auth/membership reads', () => {
    const src = readSrc('src/pages/ClubHomePage.tsx');
    const loadFnStart = src.indexOf('const loadClubData = async');
    const startedAtIdx = src.indexOf('const loadStartedAtMs = Date.now();', loadFnStart);
    const getAuthIdx = src.indexOf('getAuthUser()', loadFnStart);
    expect(loadFnStart).toBeGreaterThan(-1);
    expect(startedAtIdx).toBeGreaterThan(loadFnStart);
    expect(startedAtIdx).toBeLessThan(getAuthIdx);
  });
});
