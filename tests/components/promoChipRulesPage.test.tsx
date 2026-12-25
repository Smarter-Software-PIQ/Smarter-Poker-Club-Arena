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
    expect(doc.querySelector('.promo-steps')).toHaveTextContent('Pay 2 In Fees Per 1 Won');
    expect(doc.textContent).not.toMatch(/[24]×|Principal|Qualifying/);
    expect(doc.textContent).toContain(
      'Promo-Only Players Who Have Never Deposited Must Wait At Least 14 Days From Signup'
    );
    expect(doc.textContent).toContain('Collect Approved Cashouts On The 15th Of Every Month.');
    expect(doc.querySelector('a[href$="/legal/tos#promo-play-through"]')).toBeTruthy();
  });
  it('uses 4x on all promo chips received first and 2x on profit beyond that', () => {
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
      expect(screen.getByText('Pay ' + principal + ' In Fees').parentElement).toHaveTextContent(
        'Minimum Required On All ' +
          award +
          ' Free Chips Received Before Cashing Out A Single Chip.'
      );
      expect(screen.getByText('Pay 2 In Fees Per 1 Won').parentElement).toHaveTextContent(
        'After ' +
          principal +
          ' In Fees, Pay Twice Your Winnings In Fees. Then All Of Your Winnings Unlock Together.'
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
