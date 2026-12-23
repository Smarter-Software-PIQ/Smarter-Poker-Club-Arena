import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (rel: string) => readFileSync(resolve(__dirname, '../..', rel), 'utf8');

describe('legacy /clubs/:clubId/jackpot page is removed from all public forward-facing surfaces', () => {
  it('redirects public /clubs/:clubId/jackpot to the club lobby BBJ modal and restricts BadBeatJackpotPage to PlatformStaffGuard only', () => {
    const app = read('src/App.tsx');
    expect(app).toContain('`/clubs/${clubId}?bbj=1`');
    const publicRouteMatch = app.match(/<Route[\s\S]*?path="clubs\/:clubId\/jackpot"[\s\S]*?\/>/);
    expect(publicRouteMatch?.[0]).toBeTruthy();
    expect(publicRouteMatch?.[0]).toContain('<ClubJackpotModalRedirect />');
    expect(publicRouteMatch?.[0]).not.toContain('<BadBeatJackpotPage');

    const adminRouteMatch = app.match(
      /<Route[\s\S]*?path="admin\/clubs\/:clubId\/jackpot"[\s\S]*?<BadBeatJackpotPage \/>[\s\S]*?\/>/
    );
    expect(adminRouteMatch?.[0]).toBeTruthy();
    expect(adminRouteMatch?.[0]).toContain('<PlatformStaffGuard>');
  });

  it('opens the live Bad Beat Jackpot modal from the Promotions page instead of navigating to /jackpot', () => {
    const promos = read('src/components/lobby/ClubPromotions.tsx');
    expect(promos).not.toContain("'/jackpot'");
    expect(promos).toContain('<ClubBBJModal');
    expect(promos).toContain('setShowBBJInfo(true)');
    expect(promos).toContain('onOpenBBJ={');
  });

  it('never navigates to /clubs/:clubId/jackpot from Cashier, My Wallets, or Club Financials', () => {
    for (const file of [
      'src/pages/CashierPage.tsx',
      'src/components/wallet/CashierMyWallets.tsx',
      'src/pages/ClubFinancialsPage.tsx',
    ]) {
      const src = read(file);
      expect(src, file).not.toContain('/jackpot');
      expect(src, file).toContain('<ClubBBJModal');
    }
  });

  it('opens BBJInfoModal in ClubHomePage when redirected with ?bbj=1', () => {
    const lobby = read('src/pages/ClubHomePage.tsx');
    expect(lobby).toContain("searchParams.get('bbj') !== '1'");
    expect(lobby).toContain('setShowBBJInfo(true)');
  });
});
