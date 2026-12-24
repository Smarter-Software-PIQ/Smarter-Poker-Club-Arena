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
    expect(doc.querySelector('.promo-steps')).toHaveTextContent('Pay 50 In Fees');
    expect(doc.querySelector('.promo-steps')).toHaveTextContent('Pay 100 In Fees');
    expect(doc.textContent).not.toMatch(/[24]×|Principal|Qualifying/);
    expect(doc.textContent).toContain(
      'Promo-Only Players Who Have Never Deposited Collect Approved Cashouts On The 15th Of Every Month.'
    );
    expect(doc.querySelector('a[href$="/legal/tos#promo-play-through"]')).toBeTruthy();
  });
  it('uses the original award for both targets and carries the first fees forward', () => {
    render(
      <MemoryRouter initialEntries={['/legal/promo-chips']}>
        <PromoChipRulesPage />
      </MemoryRouter>
    );
    expect(screen.getByRole('button', { name: '25 Chips', pressed: true })).toBeInTheDocument();
    for (const [award, profit, principal] of [
      [10, 20, 40],
      [50, 100, 200],
      [100, 200, 400],
      [25, 50, 100],
    ]) {
      fireEvent.click(screen.getByRole('button', { name: award + ' Chips' }));
      expect(screen.getByRole('button', { pressed: true })).toHaveTextContent(award + ' Chips');
      const steps = screen.getByRole('list');
      expect(steps).toHaveTextContent('Your ' + award + ' Free Chips Are Ready To Play.');
      expect(screen.getByText('Pay ' + profit + ' In Fees').parentElement).toHaveTextContent(
        'Cash Out Anything You Won With Them.'
      );
      expect(screen.getByText('Pay ' + principal + ' In Fees').parentElement).toHaveTextContent(
        'Cash Out The ' + award + ' Free Chips Too.'
      );
      expect(screen.getByText('Only ' + profit + ' More')).toBeInTheDocument();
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
