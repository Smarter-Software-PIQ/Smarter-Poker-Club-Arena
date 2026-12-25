import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import PromoChipRulesLink from '../../src/components/legal/PromoChipRulesLink';
import PromoChipRulesPage from '../../src/pages/legal/PromoChipRulesPage';
import TermsOfServicePage from '../../src/pages/legal/TermsOfServicePage';
import { renderPublicPage } from '../../src/prerender/entry-server';

afterEach(cleanup);

describe('Promo Chip Rules', () => {
  it('links from public Promotion Rules to a readable example before JavaScript starts', () => {
    const doc = document.createElement('div');
    doc.innerHTML = renderPublicPage('/legal/promotions').html;
    expect(doc.querySelector('a[href$="/legal/promo-chips"]')).toBeTruthy();
    const guide = renderPublicPage('/legal/promo-chips');
    expect(guide.seo.canonicalPath).toBe('/legal/promo-chips');
    expect(guide.seo.index).toBe(true);
    doc.innerHTML = guide.html;
    expect(doc.querySelector('h1')).toHaveTextContent('Promo Chip Rules');
    expect(doc.querySelector('.promo-steps')).toHaveTextContent('Every 5 In Fees Unlocks 1.25');
    expect(doc.querySelector('.promo-steps')).toHaveTextContent('Then Your Winnings');
    expect(doc.textContent).not.toMatch(/[24]×|Principal|Qualifying/);
    expect(doc.textContent).toContain('Your First Cashout Opens 14 Days After You Signed Up');
    expect(doc.textContent).toContain('Paid On The 15th Of Every Month.');
    expect(doc.textContent).toContain('Deposited 100 Chips, That Limit Is Gone.');
    expect(doc.textContent).toContain('No. The Rules Stay On Your Free Chips');
    expect(doc.querySelector('a[href$="/legal/tos#promo-play-through"]')).toBeTruthy();
  });
  it('unlocks 5% of the free chips for each 5% of the 4x, then winnings for 2x', () => {
    render(
      <MemoryRouter initialEntries={['/legal/promo-chips']}>
        <PromoChipRulesPage />
      </MemoryRouter>
    );
    expect(screen.getByRole('button', { name: '25 Chips', pressed: true })).toBeInTheDocument();
    for (const [award, principal] of [
      [10, 40],
      [50, 200],
      [100, 400],
      [25, 100],
    ]) {
      fireEvent.click(screen.getByRole('button', { name: award + ' Chips' }));
      expect(screen.getByRole('button', { pressed: true })).toHaveTextContent(award + ' Chips');
      const steps = screen.getByRole('list');
      expect(steps).toHaveTextContent('Your ' + award + ' Free Chips Are Ready To Play.');
      expect(steps).toHaveTextContent(`Every ${principal / 20} In Fees Unlocks ${award / 20}`);
      expect(steps).toHaveTextContent(
        `5% At A Time. At ${principal} In Fees, All ${award} Free Chips Are Yours.`
      );
      expect(steps).toHaveTextContent(
        `After ${principal} In Fees, Pay 2 In Fees For Every 1 You Won. Then All Your Winnings Unlock Together.`
      );
    }
    expect(screen.getByRole('link', { name: 'Open Wallet' })).toHaveAttribute('href', '/wallet');
  });

  it('keeps the public link shareable and returns to the originating club wallet', () => {
    render(
      <MemoryRouter>
        <Routes>
          <Route path="/" element={<PromoChipRulesLink club="kings-club" />} />
          <Route path="/legal/promo-chips" element={<PromoChipRulesPage />} />
        </Routes>
      </MemoryRouter>
    );
    const link = screen.getByRole('link', { name: 'Promo Chip Rules' });
    expect(link).toHaveAttribute('href', '/legal/promo-chips');
    fireEvent.click(link);
    expect(screen.getByRole('link', { name: 'Open Wallet' })).toHaveAttribute(
      'href',
      '/wallet?club=kings-club'
    );
  });

  it('takes Full Terms readers straight to the play-through section', () => {
    render(
      <MemoryRouter initialEntries={['/legal/promo-chips']}>
        <Routes>
          <Route path="/legal/promo-chips" element={<PromoChipRulesPage />} />
          <Route path="/legal/tos" element={<TermsOfServicePage />} />
        </Routes>
      </MemoryRouter>
    );
    fireEvent.click(screen.getByRole('link', { name: 'Full Terms' }));
    expect(document.getElementById('promo-play-through')).toHaveFocus();
  });
});
