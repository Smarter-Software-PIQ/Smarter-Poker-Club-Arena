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
    expect(doc.querySelector('.promo-steps')).toHaveTextContent('Pay 100 In Fees');
    expect(doc.textContent).not.toMatch(/5%|Quarter|Little At A Time|Steps As You Pay/);
    expect(doc.querySelector('.promo-steps')).toHaveTextContent('Then Your Winnings');
    expect(doc.textContent).not.toMatch(/[24]×|Principal|Qualifying/);
    expect(doc.textContent).toContain(
      'Promo-Only Accounts And Promo Cashouts Open 14 Days After Signup.'
    );
    expect(doc.textContent).toContain('Paid From The 15th Of Every Month.');
    expect(doc.textContent).toContain('Deposited 100 Chips, That Limit Is Gone.');
    expect(doc.textContent).toContain('No. Cashout Rules Still Apply.');
    expect(doc.textContent).toContain('Add-Ons Of Any Price Without A Deposit.');
    expect(doc.textContent).toContain(
      'All Agents Combined Can Send You Up To 50 Promo Chips Per Club In Any 7 Days.'
    );
    expect(doc.textContent).toContain('You Can Keep And Play More Than 50 Promo Chips.');
    expect(doc.textContent).not.toMatch(/Events Up To 50 Chips|Free Chips Play Stakes Up To/);
    expect(doc.querySelector('a[href$="/legal/tos#promo-play-through"]')).toBeTruthy();
  });
  it('cashes out the free chips at the whole 4x, then winnings for 2x, 14 days after signup', () => {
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
      expect(steps).toHaveTextContent(
        `Pay ${principal} In FeesThat Is 4 Times ${award}. Then You Can Cash Out All ${award} Free Chips.`
      );
      expect(steps).toHaveTextContent('Cashouts Open 14 Days After You Signed Up.');
      expect(steps).toHaveTextContent(
        `After ${principal} In Fees, Pay 2 In Fees For Every 1 You Won. Then You Can Cash Out All Your Winnings.`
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
