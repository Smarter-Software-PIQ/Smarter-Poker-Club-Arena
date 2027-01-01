import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { expect, it } from 'vitest';
import { DailyRewardsNav } from '../../src/components/daily-bonus/DailyRewardsNav';

it('opens Check-In from a monthly ledger and returns to Missions under the Arena base', () => {
  render(
    <MemoryRouter
      basename="/hub/club-arena"
      initialEntries={['/hub/club-arena/challenges/monthly?club=kings-club']}
    >
      <Routes>
        <Route path="challenges/:cycle?" element={<DailyRewardsNav current="challenges" />} />
        <Route path="bonuses" element={<DailyRewardsNav current="bonuses" />} />
        <Route path="achievements" element={<DailyRewardsNav current="achievements" />} />
      </Routes>
    </MemoryRouter>
  );
  const bonus = screen.getByRole('link', { name: 'Check-In' });
  expect(bonus.getAttribute('href')).toBe('/hub/club-arena/bonuses?club=kings-club');
  fireEvent.click(screen.getByRole('link', { name: 'Achievements' }));
  expect(screen.getByRole('link', { current: 'page' }).getAttribute('href')).toBe(
    '/hub/club-arena/achievements?club=kings-club'
  );
  fireEvent.click(screen.getByRole('link', { name: 'Check-In' }));
  expect(screen.getByRole('link', { current: 'page' }).textContent).toBe('Check-In');
  fireEvent.click(screen.getByRole('link', { name: 'Missions' }));
  expect(screen.getByRole('link', { current: 'page' }).textContent).toBe('Missions');
});
