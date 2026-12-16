import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const tablePage = readFileSync(join(process.cwd(), 'src/pages/TablePage.tsx'), 'utf8');
const tournamentService = readFileSync(
  join(process.cwd(), 'src/services/TournamentService.ts'),
  'utf8'
);

describe('an open add-on window survives client reconnects', () => {
  it('loads the durable add-on contract with the tournament bootstrap row', () => {
    expect(tablePage).toMatch(
      /\.from\('tournaments'\)[\s\S]*?\.select\([\s\S]*?addon_period_triggered[\s\S]*?addon_period_started_at[\s\S]*?addon_period_ends_at[\s\S]*?prize_pool_finalized/
    );
  });

  it('uses one quote and absolute-deadline presenter for bootstrap and Realtime', () => {
    expect(tablePage).toContain('const presentAddOnOffer = async');
    expect(tablePage).toMatch(
      /const presentPersistedAddOnOffer = async[\s\S]*?const now = serverNow\(\);[\s\S]*?addon_period_triggered === true[\s\S]*?startsAt <= now[\s\S]*?endsAt > now[\s\S]*?presentAddOnOffer\(\{[\s\S]*?endsAt: tournamentRow\?\.addon_period_ends_at/
    );
    expect(tablePage).toMatch(
      /void presentPersistedAddOnOffer\([\s\S]*?tournData as Record<string, unknown>/
    );
    expect(tablePage).toMatch(
      /data\?\.type === 'ADDON_PERIOD_START'[\s\S]*?refreshPersistedAddOnOffer\(/
    );
    expect(tablePage).not.toMatch(
      /resolvedEndMs\s*=\s*Number\.isFinite\(broadcastEndMs\)[\s\S]*?Date\.now\(\)\s*\+/
    );
  });

  it('never turns an explicit zero add-on fee into a surcharge fallback', () => {
    expect(tablePage).toMatch(
      /const rawFee = Number\(addonData\.addOnFee\)[\s\S]*?Number\.isFinite\(rawFee\)[\s\S]*?if \(!cost \|\| !chips \|\| !Number\.isFinite\(fee\)\)/
    );
  });

  it('presents only to a playing player without an add-on who still owns a live seat', () => {
    expect(tablePage).toMatch(
      /Promise\.all\(\[[\s\S]*?readTableFundingBalance[\s\S]*?\.from\('tournament_players'\)[\s\S]*?\.select\('status, add_on'\)[\s\S]*?\.from\('table_seats'\)[\s\S]*?\.is\('left_at', null\)/
    );
    expect(tablePage).toMatch(
      /if \(playerProof\.data\?\.add_on === true\)[\s\S]*?opened: false[\s\S]*?if \(!playerProof\.data \|\| playerProof\.data\.status !== 'playing' \|\| !seatProof\.data\)[\s\S]*?opened: false/
    );
    expect(tablePage).toMatch(
      /if \(playerProof\.error \|\| seatProof\.error\)[\s\S]*?opened: false/
    );
  });

  it('does not let stale bootstrap work regress or reopen a newer offer', () => {
    expect(tablePage).toContain('const addOnPresentationEpochRef = useRef(0)');
    expect(tablePage).toMatch(
      /const presentationEpoch = \+\+addOnPresentationEpochRef\.current[\s\S]*?presentationEpoch !== addOnPresentationEpochRef\.current/
    );
    expect(tablePage).toMatch(
      /data\?\.type === 'ADDON_PERIOD_END'[\s\S]*?addOnPresentationEpochRef\.current \+= 1;[\s\S]*?active: false/
    );
    expect(tablePage).toMatch(
      /processAddOn\([\s\S]*?addOnPresentationEpochRef\.current \+= 1;[\s\S]*?active: false/
    );
    expect(tablePage).toMatch(
      /onAddOnDecline=\{\(\) => \{[\s\S]*?addOnPresentationEpochRef\.current \+= 1;[\s\S]*?active: false/
    );
  });

  it('re-reads the durable window after maintenance thaw and engine reconnect', () => {
    expect(tablePage).toMatch(
      /const refreshPersistedAddOnOfferRef = useRef<\s*\(\(\) => Promise<\{ opened: boolean; reason\?: string \}>\) \| null\s*>\(null\)/
    );
    expect(tablePage).toMatch(
      /const refreshPersistedAddOnOffer = async[\s\S]*?\.from\('tournaments'\)[\s\S]*?addon_period_ends_at[\s\S]*?presentPersistedAddOnOffer/
    );
    expect(tablePage).toMatch(
      /engineWsStatus !== 'connected'[\s\S]*?refreshPersistedAddOnOfferRef\.current\?\.\(\)/
    );
    expect(tablePage).toMatch(
      /evt\.type === 'MAINTENANCE_BREAK_ENDED'[\s\S]*?refreshPersistedAddOnOfferRef\.current\?\.\(\)/
    );
  });

  it('requires the completed late-entry boundary even for pre-seated Free Buy players', () => {
    expect(tablePage).toMatch(
      /const now = serverNow\(\);[\s\S]*?tournamentAddOnEntryBoundaryPassed\(tournamentRow, now\)/
    );
    expect(tournamentService).toMatch(
      /async canAddOn\([\s\S]*?tournamentAddOnEntryBoundaryPassed\(/
    );
  });
});
