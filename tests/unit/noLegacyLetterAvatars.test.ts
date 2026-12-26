/**
 * Permanent structural hardening guard:
 *  1. A missing portrait resolves to the player’s assigned library avatar.
 *  2. Legacy generated letter-monogram SVGs are refused at the write boundary
 *     (AvatarService.isLibraryAvatarUrl) and replaced with a portrait at read
 *     boundaries, while intentional poker-symbol Quick Avatars stay valid.
 *  3. No audited Club Arena player-avatar surface falls back to DiceBear
 *     identicons, bare initial spans, or unprefixed relative /avatars/table/*
 *     paths that break on ca-static.smarter.poker or native shells.
 *  4. TableMenu reads arenaAvatarUrl (never the social photo avatarUrl) and
 *     AvatarGallery resolves previews/tiles through getAvatarWithFallback.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { AVATAR_ART_REVISION } from '../../src/lib/avatarArtRevision';
import {
  DEFAULT_POKER_AVATAR_URL,
  assignedPokerAvatar,
  OFFLINE_POKER_AVATAR,
  generateAvatarSvg,
  generateDefaultAvatar,
  getAvatarWithFallback,
  getDefaultPokerAvatarUrl,
  handleAvatarImageError,
  isLegacyLetterAvatarSvg,
} from '../../src/utils/avatarGenerator';
import { resolveAvatarDisplay } from '../../src/utils/avatarUtils';
import { isLibraryAvatarUrl } from '../../src/services/AvatarService';
import { composeQuickAvatar } from '../../src/components/customization/AvatarCustomizer';
import { AVATAR_CROWN_TOP } from '../../src/components/table/avatarCrownBounds';

const ROOT = resolve(__dirname, '../../');
const readSrc = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8');

const NINJA_URL = `https://smarter.poker/avatars/table/free_ninja@2x.webp?art=${AVATAR_ART_REVISION}`;

describe('Avatar default & no-legacy-letter-avatar hardening', () => {
  it('leaves poker portraits to the profile read on every session hydration path', () => {
    for (const path of [
      'src/core/IdentityDNA.ts',
      'src/components/auth/AuthGuard.tsx',
      'src/hooks/useAuthUser.ts',
    ]) {
      const src = readSrc(path);
      expect(src, path).not.toMatch(/avatar_url:\s*(?:(?:user_)?metadata\??\.avatar_url|null[,}])/);
    }
  });
  it('keeps the same free portrait for each player across missing, initial and identicon reads', () => {
    const id = '10000000-0000-4000-8000-00000000000c';
    expect(assignedPokerAvatar(id)).toBe('/avatars/table/free_lion@2x.webp');
    for (const value of [
      null,
      '  ',
      'S',
      'https://ui-avatars.com/api/?name=S',
      generateAvatarSvg(id, 'S'),
    ]) {
      expect(getAvatarWithFallback(value, id, 'S')).toContain(assignedPokerAvatar(id));
    }
    expect(getAvatarWithFallback('/avatars/table/free_ninja@2x.webp', id, 'S')).toBe(NINJA_URL);
  });
  it('routes every empty or legacy letter-monogram input to Shadow Ninja without breaking Quick Avatars', () => {
    expect(DEFAULT_POKER_AVATAR_URL).toBe('/avatars/table/free_ninja@2x.webp');
    const legacy = generateAvatarSvg('u-1', 'Slacky');
    const fallback = generateDefaultAvatar();
    const quickSpade = composeQuickAvatar('♠', '#3b82f6');

    expect(isLegacyLetterAvatarSvg(legacy)).toBe(true);
    expect(isLegacyLetterAvatarSvg(fallback)).toBe(true);
    expect(isLegacyLetterAvatarSvg(quickSpade)).toBe(false);

    expect(getAvatarWithFallback(null, 'u-1', 'Slacky')).toBe(NINJA_URL);
    expect(getAvatarWithFallback('', 'u-1', 'Slacky')).toBe(NINJA_URL);
    expect(getAvatarWithFallback(legacy, 'u-1', 'Slacky')).toBe(NINJA_URL);
    expect(getAvatarWithFallback(fallback, 'u-1', 'Slacky')).toBe(NINJA_URL);
    expect(getAvatarWithFallback(quickSpade, 'u-1', 'Slacky')).toBe(quickSpade);

    // resolveAvatarDisplay delegates to the same single source of truth (never DiceBear)
    expect(resolveAvatarDisplay(null, 'u-1')).toBe(NINJA_URL);
    expect(resolveAvatarDisplay(legacy, 'u-1')).toBe(NINJA_URL);
    expect(resolveAvatarDisplay('/avatars/table/custom_slacky_14b3e77af33d@2x.webp', 'u-1')).toBe(
      'https://smarter.poker/avatars/table/custom_slacky_14b3e77af33d@2x.webp'
    );
  });

  it('refuses legacy letter-monogram SVGs at the AvatarService write boundary', () => {
    expect(isLibraryAvatarUrl(generateAvatarSvg('u-1', 'AB'))).toBe(false);
    expect(isLibraryAvatarUrl(generateDefaultAvatar())).toBe(false);
    expect(isLibraryAvatarUrl(composeQuickAvatar('♠', '#3b82f6'))).toBe(true);
    expect(isLibraryAvatarUrl('/avatars/table/free_ninja@2x.webp')).toBe(true);
    expect(isLibraryAvatarUrl('/avatars/table/custom_slacky_14b3e77af33d@2x.webp')).toBe(true);
  });

  it('measures Slacky custom portrait crown headroom in avatarCrownBounds', () => {
    expect(AVATAR_CROWN_TOP['custom_slacky_14b3e77af33d@2x.webp']).toBeCloseTo(51 / 512, 6);
  });

  it('has zero DiceBear identicon references in avatarUtils or callers', () => {
    for (const rel of [
      'src/utils/avatarUtils.ts',
      'src/components/table/SettingsPanel.tsx',
      'src/components/table/SpectatorOverlay.tsx',
      'src/components/agent/AgentPromoPanel.tsx',
    ]) {
      expect(readSrc(rel), `${rel} must not reference dicebear`).not.toMatch(/dicebear/i);
    }
  });

  it('routes every audited player-avatar surface through getAvatarWithFallback and removes bare initial fallbacks', () => {
    const surfaces: Array<{ file: string; forbidden?: RegExp }> = [
      { file: 'src/components/stats/NemesisPanel.tsx', forbidden: /nemesis-avatar-fallback/ },
      { file: 'src/components/admin/ClubMemberManagement.tsx', forbidden: /username\.charAt\(0\)/ },
      {
        file: 'src/components/agent/AgentHierarchyTree.tsx',
        forbidden: /\(node\.displayName \|\| '\?'\)\[0\]/,
      },
      { file: 'src/components/agent/PlayerInviteModal.tsx', forbidden: /playerInitial/ },
      {
        file: 'src/pages/SuperAgentDashboard.tsx',
        forbidden: /\(player\.displayName \|\| 'P'\)\[0\]/,
      },
      {
        file: 'src/pages/club/ClubDashboard.tsx',
        forbidden: /<span>\{(?:player|m)\.displayName\.charAt\(0\)\}<\/span>/,
      },
      { file: 'src/components/table/ClubProfileModal.tsx', forbidden: /cpc__avatar--initial/ },
      { file: 'src/components/social/FriendActivityFeed.tsx', forbidden: /item\.username\[0\]/ },
      { file: 'src/pages/ProfilePage.tsx', forbidden: /styles\.avatarDefault/ },
      { file: 'src/components/wallet/WalletCashierModal.tsx' },
      { file: 'src/pages/UnionDashboardPage.tsx' },
      { file: 'src/components/gameplay/PlayerNotesPanel.tsx' },
      { file: 'src/pages/NotificationsPage.tsx' },
      { file: 'src/components/customization/AvatarGallery.tsx' },
      { file: 'src/components/modals/CompleteProfileModal.tsx' },
    ];

    for (const { file, forbidden } of surfaces) {
      const src = readSrc(file);
      expect(src, `${file} must use getAvatarWithFallback`).toContain('getAvatarWithFallback(');
      if (forbidden) {
        expect(src, `${file} must not retain bare initial fallback`).not.toMatch(forbidden);
      }
    }
  });

  it('wires TableMenu to arenaAvatarUrl (never social avatarUrl) and GlobalHeader prefixes relative /avatars/', () => {
    const tableMenu = readSrc('src/components/table/TableMenu.tsx');
    expect(tableMenu).toContain('useHeaderDataStore((s) => s.arenaAvatarUrl)');
    expect(tableMenu).not.toContain('useHeaderDataStore((s) => s.avatarUrl)');
    expect(tableMenu).toContain('DEFAULT_POKER_AVATAR_URL');

    const header = readSrc('src/components/navigation/GlobalHeader.tsx');
    expect(header).toMatch(/startsWith\('\/avatars\/'\)/);

    const dock = readSrc('src/components/messenger/dock/MessengerDock.jsx');
    const chat = readSrc('src/components/messenger/dock/MessengerChat.jsx');
    expect(dock).not.toContain('dock-initial');
    expect(chat).not.toContain('dock-initial');
    expect(dock).toContain('free_ninja@2x.webp');
    expect(chat).toContain('free_ninja@2x.webp');

    const cashout = readSrc('src/components/agent/AgentCashoutPanel.tsx');
    expect(cashout).toContain('resolveCashoutAvatar(');
    expect(cashout).toContain('free_ninja@2x.webp');
    expect(cashout).toMatch(/startsWith\('\/avatars\/'\)/);
    expect(cashout).not.toContain('generateDefaultAvatar');
  });

  it('swaps broken player avatar images to Shadow Ninja once via handleAvatarImageError without looping', () => {
    const img = document.createElement('img');
    img.src = 'https://example.test/broken-portrait.webp';
    handleAvatarImageError({ currentTarget: img });
    expect(img.src).toBe(getDefaultPokerAvatarUrl());
    expect(img.dataset.avatarFallbackApplied).toBe('1');

    // Second error (e.g. offline device) stops retrying rather than looping or drawing letters
    handleAvatarImageError({ currentTarget: img });
    expect(img.getAttribute('src')).toBe(OFFLINE_POKER_AVATAR);
    handleAvatarImageError({ currentTarget: img });
    expect(img.getAttribute('src')).toBe(OFFLINE_POKER_AVATAR);
    expect(isLegacyLetterAvatarSvg(img.src)).toBe(false);
    expect(decodeURIComponent(img.src)).toContain('<path');
  });

  it('forbids generateAvatarSvg, generateDefaultAvatar, and player-avatar-initials across all Club Arena UI source files', async () => {
    const walk = (dir: string, out: string[] = []): string[] => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name.startsWith('.')) {
          continue;
        }
        const full = join(dir, entry.name);
        if (entry.isDirectory()) walk(full, out);
        else if (/\.(?:tsx?|jsx?)$/.test(entry.name)) out.push(full);
      }
      return out;
    };

    const files = walk(resolve(ROOT, 'src'))
      .sort()
      .filter((full) => full.replace(ROOT + '/', '') !== 'src/utils/avatarGenerator.ts');
    const perFile = new Array<string[]>(files.length);
    let nextIndex = 0;
    await Promise.all(
      Array.from({ length: 32 }, async () => {
        while (nextIndex < files.length) {
          const idx = nextIndex;
          nextIndex += 1;
          const full = files[idx];
          const rel = full.replace(ROOT + '/', '');
          const src = await readFile(full, 'utf8');
          const found: string[] = [];
          if (/\bgenerateAvatarSvg\b/.test(src)) {
            found.push(
              `${rel}: calls/imports generateAvatarSvg (use getAvatarWithFallback / handleAvatarImageError)`
            );
          }
          if (/\bgenerateDefaultAvatar\b/.test(src)) {
            found.push(
              `${rel}: calls/imports generateDefaultAvatar (use getDefaultPokerAvatarUrl / handleAvatarImageError)`
            );
          }
          if (/player-avatar-initials/.test(src)) {
            found.push(
              `${rel}: renders player-avatar-initials (default avatar must be Shadow Ninja)`
            );
          }
          perFile[idx] = found;
        }
      })
    );
    const offenders = perFile.flat();

    expect(offenders).toEqual([]);

    // Player surfaces newly hardened against bare letter fallbacks:
    for (const rel of [
      'src/components/avatars/PlayerAvatar.tsx',
      'src/components/table/SeatSlot.tsx',
      'src/components/table/SpectatorBadge.tsx',
      'src/components/tournament/details/UnionsTab.tsx',
      'src/pages/ClubDetailPage.tsx',
      'src/pages/LeaderboardPage.tsx',
    ]) {
      const src = readSrc(rel);
      expect(src, `${rel} must route through getAvatarWithFallback`).toContain(
        'getAvatarWithFallback('
      );
    }
    const leaderboard = readSrc('src/pages/LeaderboardPage.tsx');
    expect(leaderboard).toContain('handleAvatarImageError');
    expect(leaderboard).not.toMatch(/leaderboardDisplayName\([^)]*\)\s*\|\|\s*'\?'\)\[0\]/);
    expect(leaderboard).not.toMatch(/<div className="entry-avatar">\s*<span>You<\/span>/);
    const clubDetail = readSrc('src/pages/ClubDetailPage.tsx');
    expect(clubDetail).not.toMatch(
      /member\.username\.charAt\(0\)|pm\.username\.charAt\(0\)|agent\.displayName\?\.charAt\(0\)/
    );
    const spectator = readSrc('src/components/table/SpectatorBadge.tsx');
    expect(spectator).not.toMatch(/charAt\(0\)/);
    const seatSlot = readSrc('src/components/table/SeatSlot.tsx');
    expect(seatSlot).toContain('getDefaultPokerAvatarUrl()');
  });
});
