import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_TABLE_SKIN_ID } from '../../src/assets/tableAssets';
import {
  isCanonicalTosProfileReadResponse,
  isCanonicalTosProfileReadUrl,
} from '../e2e/support/ensureAcceptedTerms';

const ROOT = resolve(__dirname, '../..');
const readRepoFile = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8');

describe('post-deploy E2E contract hardening (2026-12-23)', () => {
  it('ensureAcceptedTerms matches get_my_full_profile RPC as well as standalone and coalesced profiles GET reads', () => {
    // Primary native ownProfile door from src/lib/ownProfile.ts (PR #14013)
    expect(
      isCanonicalTosProfileReadResponse(
        'POST',
        'https://kuklfnapbkmacvwxktbh.supabase.co/rest/v1/rpc/get_my_full_profile?id=eq.abc'
      )
    ).toBe(true);
    expect(
      isCanonicalTosProfileReadResponse(
        'GET',
        'https://kuklfnapbkmacvwxktbh.supabase.co/rest/v1/rpc/get_my_full_profile?id=eq.abc'
      )
    ).toBe(false);

    expect(
      isCanonicalTosProfileReadUrl(
        'https://kuklfnapbkmacvwxktbh.supabase.co/rest/v1/profiles?select=club_arena_tos_accepted_at,club_arena_tos_revision&id=eq.abc'
      )
    ).toBe(true);

    // Coalesced read from src/lib/ownProfile.ts (PR #14013)
    expect(
      isCanonicalTosProfileReadUrl(
        'https://kuklfnapbkmacvwxktbh.supabase.co/rest/v1/profiles?select=id,username,avatar_url,club_arena_tos_accepted_at,club_arena_tos_revision,diamonds&id=eq.abc'
      )
    ).toBe(true);

    // Reject reads missing either ToS column or targeting another table
    expect(
      isCanonicalTosProfileReadUrl(
        'https://kuklfnapbkmacvwxktbh.supabase.co/rest/v1/profiles?select=id,username,club_arena_tos_revision&id=eq.abc'
      )
    ).toBe(false);
    expect(
      isCanonicalTosProfileReadUrl(
        'https://kuklfnapbkmacvwxktbh.supabase.co/rest/v1/clubs?select=club_arena_tos_accepted_at,club_arena_tos_revision'
      )
    ).toBe(false);
  });

  it('customization E2E baselines stay pinned to DEFAULT_TABLE_SKIN_ID', () => {
    const realtime = readRepoFile('tests/e2e/production-customization-realtime.spec.ts');
    const runtime = readRepoFile('tests/e2e/gameplay-customization-runtime.spec.ts');
    const studios = readRepoFile('tests/e2e/customization-studios.spec.ts');

    const houseClassicBlock = realtime.match(/'House Classic':\s*\{[\s\S]*?\}/)?.[0] ?? '';
    expect(houseClassicBlock).toContain(`table: '${DEFAULT_TABLE_SKIN_ID}'`);

    const baselineBlock = runtime.match(/const BASELINE = \{[\s\S]*?\} as const;/)?.[0] ?? '';
    expect(baselineBlock).toContain(`table_id: '${DEFAULT_TABLE_SKIN_ID}'`);

    const defaultSelectionBlock =
      studios.match(/const DEFAULT_SELECTION = \{[\s\S]*?\};/)?.[0] ?? '';
    expect(defaultSelectionBlock).toContain(`table_id: '${DEFAULT_TABLE_SKIN_ID}'`);
  });

  it('club-lobby promotions pill E2E accepts both zero-reward and ready-reward labels', () => {
    const lobbySpec = readRepoFile('tests/e2e/club-lobby.spec.ts');
    expect(lobbySpec).toContain('/View Offers And Bonuses|\\d+ Rewards? Ready/');
  });

  it('xmtt-observer E2E supports split GET data + HEAD exact-count reads', () => {
    const xmttSpec = readRepoFile('tests/e2e/routes/xmtt-observer.spec.ts');
    expect(xmttSpec).toContain("response.request().method() === 'HEAD'");
    expect(xmttSpec).toContain('parseExactContentRangeTotal');
  });
});
