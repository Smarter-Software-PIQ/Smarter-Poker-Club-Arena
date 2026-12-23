import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(__dirname, '..');
const readRepo = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

describe('a club lobby surfaces pending KINGS CLUB ad offers cleanly', () => {
  it('mounts KingsClubLobbyOfferStrip inside ClubHomePage for non-automatic clubs', () => {
    const page = readRepo('src/pages/ClubHomePage.tsx');
    expect(page).toMatch(
      /import KingsClubLobbyOfferStrip from ['"]\.\.\/components\/club\/KingsClubLobbyOfferStrip['"]/
    );
    expect(page).toMatch(
      /<KingsClubLobbyOfferStrip[\s\S]*?clubId=\{club\.id\}[\s\S]*?clubNumber=\{club\.club_id\}[\s\S]*?userId=\{currentUser\?\.id\}/
    );
  });

  it('scopes the strip to signed-in KINGS CLUB sessions and supports 6-digit code, resend, typo fix, and 2-step ticket35 unlock', () => {
    const src = readRepo('src/components/club/KingsClubLobbyOfferStrip.tsx');
    expect(src).toContain('a41434bb-8d0c-400a-8f0d-e8b3d65afed4');
    expect(src).toContain('25450');
    expect(src).toContain('/api/email/verify-code');
    expect(src).toContain("action: 'verify_code'");
    expect(src).toContain("action: 'resend'");
    expect(src).toContain('Fix Email Typo');
    expect(src).toContain('Pick Poker Alias');
    expect(src).toContain('Join KINGS CLUB');
    expect(src).toContain('to={`/invite/${KINGS_CLUB_UUID}?i=ZG9YGMZ`}');
    expect(src).not.toContain('href={`/hub/club-arena/invite/');
    expect(src).toContain('Tap Redeem In Cashier Tickets.');
    expect(src).toContain("masterBus.emit('BALANCE_UPDATED'");
    expect(src).toContain('isWorldHubApiAvailable');
    expect(src).toContain('json.autoUnlocked');
    expect(src).not.toMatch(/#f59e0b|#fcd34d|#f5c542/i);
    expect(src).not.toContain('\u2014');
  });

  it('obeys #ClubArenaConsole machined CSS rules (zero border-radius, zero gradients, zero banned gold hexes)', () => {
    const css = readRepo('src/components/club/KingsClubLobbyOfferStrip.module.css');
    expect(css).not.toMatch(/border-radius\s*:\s*[1-9]/i);
    expect(css).not.toMatch(/linear-gradient|radial-gradient/i);
    expect(css).not.toMatch(/#f59e0b|#fcd34d|#f5c542/i);
  });

  it('shows a duplicate-account denial popup when free chips are auto-denied for a shared device', () => {
    const src = readRepo('src/components/club/KingsClubLobbyOfferStrip.tsx');
    expect(src).toContain('ca-kc-dup-denied-popup');
    expect(src).toContain('duplicate_device');
    expect(src).toContain(
      'You Already Have Another Account On This Device And Are Not Eligible For Free Chips.'
    );
    expect(src).toContain('Club Messenger');
    // Hardening: dismissal is user-scoped (never collides on shared devices) and unlocked state requires issued status
    expect(src).toContain('denialDismissStorageKey(userId)');
    expect(src).toContain('isIssuedAdOffer(data.adOffer)');
  });
});
