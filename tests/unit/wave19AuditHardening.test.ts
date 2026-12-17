import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CRITICAL_EMBED_PROBES } from '../../scripts/ops/postgrest-embed-smoke.mjs';

const readSrc = (rel: string) => readFileSync(resolve(import.meta.dirname, '../..', rel), 'utf8');

describe('Wave 19A: PK-filtered embed probe, GameServerAPI abort suppression, ticker backoff, and strict resolver abort safety', () => {
  it('every CRITICAL_EMBED_PROBES path includes an indexed PK equality filter so it cannot hit 57014 statement_timeout', () => {
    expect(CRITICAL_EMBED_PROBES.length).toBeGreaterThan(0);
    for (const probe of CRITICAL_EMBED_PROBES) {
      expect(probe.path).toContain('&id=eq.');
      expect(probe.path).toContain('&limit=1');
    }
  });

  it('GameServerAPI.ts suppresses TimeoutError/AbortError noise in getServerStatus()', () => {
    const src = readSrc('src/services/GameServerAPI.ts');
    expect(src).toContain("name === 'AbortError' || name === 'TimeoutError'");
    expect(src).toContain("msg.includes('Fetch is aborted')");
    expect(src).toContain(
      "if (!isDeadlineAbort(err)) {\n        reportError(err, 'GameServerAPI.getStatus');"
    );
  });

  it('TournamentStartingTicker.tsx guards reportError with isCanceledTickerRequest and drives feedOutage.fail on query errors', () => {
    const src = readSrc('src/components/tournament/TournamentStartingTicker.tsx');
    expect(src).toContain('let firstFeedError: unknown = null;');
    expect(src).toContain('if (firstFeedError) {\n          feedOutage.fail(firstFeedError);');
    expect(src).toContain('if (!isCanceledTickerRequest(overlayRes.error, signal))');
    expect(src).toContain('if (!isCanceledTickerRequest(opsTournamentRes.error, signal))');
    expect(src).toContain('if (!isCanceledTickerRequest(opsTableRes.error, signal))');
  });

  it('useRailSilence.ts cancels in-flight fn_rg_require_not_excluded RPC on unmount', () => {
    const src = readSrc('src/components/tournament/useRailSilence.ts');
    expect(src).toContain('abortRef.current?.abort()');
    expect(src).toContain('.abortSignal(signal)');
    expect(src).toContain('if (signal.aborted) return;');
  });

  it('strictClubIdResolver.ts and clubIdResolver.ts preserve AbortError without firing reportError when aborted', () => {
    const strictSrc = readSrc('src/utils/strictClubIdResolver.ts');
    const strictGuards = strictSrc.match(/if \(signal\?\.aborted\) \{/g) ?? [];
    expect(strictGuards.length).toBeGreaterThanOrEqual(2);

    const resolverSrc = readSrc('src/utils/clubIdResolver.ts');
    expect(resolverSrc).toContain(
      "if (signal?.aborted) {\n    throw signal.reason ?? new DOMException('The operation was aborted.', 'AbortError');"
    );
  });

  it('ClubMembersPage.tsx and MemberManagementPage.tsx propagate AbortSignal into resolveClubUUIDStrict', () => {
    const membersSrc = readSrc('src/pages/ClubMembersPage.tsx');
    expect(membersSrc).toContain('resolveClubUUIDStrict(routeClub, resolveController.signal)');
    expect(membersSrc).toContain('resolveController.abort()');

    const detailSrc = readSrc('src/pages/MemberManagementPage.tsx');
    expect(detailSrc).toContain('resolveClubUUIDStrict(clubId, controller.signal)');
  });
});
