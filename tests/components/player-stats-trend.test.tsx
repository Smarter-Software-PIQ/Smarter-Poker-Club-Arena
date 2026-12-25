import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { CoreRates, StatsTrend } from '../../src/pages/stats/StatsTrend';
import StatsSectionTabs from '../../src/pages/stats/StatsSectionTabs';
import { EMPTY_FULL } from '../../src/pages/stats/playerStatsPageModel';

afterEach(cleanup);

function sample() {
  const full = structuredClone(EMPTY_FULL);
  full.contract.quality.section_availability.sessions = true;
  full.sessions = [-3.75, 1.25].map((profit_loss, i) => ({
    profit_loss,
    date: '2026-11-02T04:00:00Z',
    ended: i === 0 ? '2026-11-03T15:00:00Z' : '2026-11-02T15:00:00Z',
    duration_minutes: 10,
    hands_played: 7,
    id: i,
    buy_in: 10,
    cash_out: 10 + profit_loss,
  }));
  full.daily = [{ date: '2026-11-02', hands: 10, profit: 17.64 }];
  return full;
}

describe('Player Stats on the club page', () => {
  it('orders sessions by close time, shows signed results and leaves the source intact', () => {
    const full = sample();
    render(<StatsTrend full={full} rangeLabel="30 Days" scope="chips" />);
    expect(screen.getByRole('heading')).toHaveTextContent('Cumulative Session P/L');
    expect(screen.getByRole('img')).toHaveAccessibleName('Net Chips -2.50 · 2 Sessions');
    expect(screen.getByText('Nov 2').nextElementSibling).toHaveTextContent('Nov 3');
    expect(full.sessions[0].profit_loss).toBe(-3.75);
  });
  it('sums fractional session amounts using chip precision', () => {
    const full = sample();
    full.sessions[0].profit_loss = 0.1;
    full.sessions[1].profit_loss = 0.2;
    render(<StatsTrend full={full} rangeLabel="30 Days" scope="chips" />);
    expect(screen.getByRole('img')).toHaveAccessibleName('Net Chips +0.30 · 2 Sessions');
  });
  it('labels the complete daily series when session coverage is limited and never mixes currencies', () => {
    const full = sample();
    full.contract.coverage.analysis_hands_capped = true;
    full.contract.coverage.analysis_sampled_sections = ['sessions'];
    render(<StatsTrend full={full} rangeLabel="7 Days" scope="diamonds" />);
    expect(screen.getByRole('heading')).toHaveTextContent('Cumulative Daily P/L');
    expect(screen.getByRole('img')).toHaveAccessibleName('Net Diamonds +17.64 · 1 Day');
    expect(screen.queryByText('Net Chips')).toBeNull();
  });
  it('does not synthesize a chart or rates over empty hands', () => {
    render(
      <>
        <StatsTrend full={EMPTY_FULL} rangeLabel="All" scope="chips" />
        <CoreRates full={EMPTY_FULL} />
      </>
    );
    expect(screen.queryByRole('img')).toBeNull();
    expect(screen.getAllByText('Not Yet Measured')).toHaveLength(3);
  });
  it('keeps a deep-linked section operable and opens all available tabs from More', () => {
    const show = vi.fn();
    const input = {
      tabs: ['overview', 'performance', 'positions', 'hands', 'analysis'] as const,
      category: 'analysis' as const,
      changeCategory: vi.fn(),
      setMoreOpen: show,
      reveal: vi.fn(),
    };
    const { rerender } = render(
      <StatsSectionTabs {...input} tabs={[...input.tabs]} expanded={false} />
    );
    expect(screen.getByRole('tab', { selected: true })).toHaveTextContent('Analysis');
    expect(screen.queryByRole('tab', { name: 'Hands' })).toBeNull();
    const tablist = screen.getByRole('tablist', { name: 'Statistics Sections' });
    const more = screen.getByRole('button', { name: 'More' });
    expect(tablist).not.toContainElement(more);
    expect(more).toHaveAttribute('aria-controls', tablist.id);
    expect(more).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(more);
    expect(show).toHaveBeenCalledWith(true);
    rerender(<StatsSectionTabs {...input} tabs={[...input.tabs]} expanded />);
    const less = screen.getByRole('button', { name: 'Less' });
    expect(tablist).not.toContainElement(less);
    expect(less).toHaveAttribute('aria-expanded', 'true');
    expect([...tablist.children].every((child) => child.getAttribute('role') === 'tab')).toBe(true);
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Analysis' }), { key: 'Home' });
    expect(input.changeCategory).toHaveBeenCalledWith('overview');
    expect(screen.getByRole('tab', { name: 'Overview' })).toHaveFocus();
    fireEvent.click(screen.getByRole('tab', { name: 'Hands' }));
    expect(input.changeCategory).toHaveBeenCalledWith('hands');
  });
});
