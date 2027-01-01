/**
 * Dan 2026-12-31: the tournament break card follows the table's chips / BB choice.
 * Stacks are read at the blinds play RESUMES on; the prize pool, the blinds and
 * the add-on are never stacks and never read BB.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import TournamentBreakScreen from '../src/components/table/TournamentBreakScreen';

afterEach(cleanup);

const card = (over = {}) => {
  const me = { rank: 4, playerName: 'KingFish', stack: 30000, isCurrentUser: true };
  render(
    <MemoryRouter>
      <TournamentBreakScreen
        isVisible
        phase="counting_down"
        breakTimeRemaining={240}
        tournamentName="Nightly"
        currentLevel={3}
        nextLevel={{ level: 5, smallBlind: 600, bigBlind: 1200, ante: 1200 } as never}
        playersRemaining={30}
        totalPlayers={90}
        averageStack={15000}
        prizePool={35000}
        topPlayers={[{ rank: 1, playerName: 'Leader', stack: 120000 }, me] as never}
        myPlayer={me as never}
        {...over}
      />
    </MemoryRouter>
  );
  const text = (selector: string) =>
    [...document.querySelectorAll(selector)].map((el) => el.textContent);
  return {
    stats: text('.break-screen__stat-value'),
    mine: text('.break-screen__my-stack')[0],
    leaders: text('.break-screen__leader-stack'),
    under: text('.break-screen__stat-sub').join(' | '),
    all: document.body.textContent ?? '',
  };
};

describe('every stack on the break card', () => {
  it('reads BB at the next level when the table reads BB, with chips under it', () => {
    const { stats, mine, leaders, under } = card({ showStacksInBB: true });
    expect(stats[1]).toBe('12.5 BB');
    expect(mine).toContain('25 BB');
    expect(leaders).toEqual(['100 BB', '25 BB']);
    expect(under).toContain('Chips');
    expect(under).not.toContain('BB');
  });

  it('reads chips when the table reads chips, with BB under it', () => {
    const { stats, mine, leaders, under } = card();
    expect([stats[1], mine, ...leaders].join(' ')).not.toContain('BB');
    expect(under).toContain('12.5 BB');
    expect(under).toContain('25 BB');
  });

  it('the leader column is headed by the unit it prints', () => {
    const unit = () =>
      document.querySelector('.break-screen__section-title + .break-screen__stat-sub')!.textContent;
    card({ showStacksInBB: true });
    expect(unit()).toBe('Big Blinds');
    cleanup();
    card();
    expect(unit()).toBe('Chips');
  });

  it('a BB figure is counted at its real width, so the row never runs into its dividers', () => {
    card({ showStacksInBB: true, averageStack: 1200 * 88.5 });
    const row = document.querySelector('.break-screen__stats') as HTMLElement;
    expect(row.style.getPropertyValue('--figure-chars')).toBe(String('88.5 BB'.length + 2));
  });

  it('the prize pool is money and stays money', () => {
    expect(card({ showStacksInBB: true }).stats[2]).not.toContain('BB');
  });

  it('with no next blind known it prints chips, never "0 BB"', () => {
    const { stats, mine } = card({ showStacksInBB: true, nextLevel: null });
    expect(`${stats[1]} ${mine}`).not.toContain('BB');
  });

  it('is handed the choice of the table it covers', () => {
    const read = (f: string) => readFileSync(resolve(__dirname, '..', f), 'utf8');
    expect(read('src/pages/TablePage.tsx')).toContain('showStacksInBB={showStacksInBB}');
    expect(read('src/components/table/TableModalsLayer.tsx')).toMatch(
      /<TournamentBreakScreen[\s\S]{0,120}showStacksInBB=\{showStacksInBB\}/
    );
  });
});
