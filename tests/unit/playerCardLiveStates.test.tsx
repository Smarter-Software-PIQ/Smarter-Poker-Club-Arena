/**
 * The live states of a Player Management card (2026-12-31): the cash strip's
 * second row and Sitting Out tag, the roll-up of a member on several cash
 * tables, the location strip (watching, detail, idle), the offline member's
 * last page on the Seen line, and the Needs Attention tags.
 */
import '@testing-library/jest-dom/vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

vi.mock('../../src/hooks/useProfilePresence', () => ({
  useOnlineNow: (_id: string, loaded: boolean) => loaded,
}));

import { MemberRow } from '../../src/pages/ClubMembersPage';
import { PlayerLocationStrip } from '../../src/components/club/PlayerLocationStrip';
import { PlayerTableButton } from '../../src/components/club/PlayerTableButton';
import type { LiveSeat } from '../../src/lib/clubLiveSeats';
import type { MemberLocation } from '../../src/lib/memberLocation';
import { mapRosterRow } from '../../src/services/ClubRosterService';

const seat = (extra: Partial<LiveSeat> = {}): LiveSeat => ({
  user_id: 'u-1',
  table_id: 't-1',
  tournament_id: null,
  name: 'PLO Madness',
  stakes: '0.50/1',
  is_tournament: false,
  alias: 'Rita',
  username: 'rita',
  avatar_url: null,
  ...extra,
});
const where = (extra: Partial<MemberLocation> = {}): MemberLocation => ({
  label: 'World Hub \u00b7 Trivia',
  area: 'World Hub',
  page: 'Trivia',
  detail: null,
  tableId: null,
  tableName: null,
  idleSeconds: 0,
  online: true,
  seenAt: Date.now(),
  ...extra,
});

function card(
  props: Partial<React.ComponentProps<typeof MemberRow>> = {},
  member: Record<string, unknown> = {}
) {
  return render(
    <MemberRow
      member={mapRosterRow({
        user_id: 'u-1',
        alias: 'Rita',
        username: 'rita',
        player_number: '1040112',
        role: 'player',
        can_view_financials: true,
        player_wallet: 12,
        is_online: true,
        last_login: new Date(Date.now() - 5 * 60_000).toISOString(),
        ...member,
      })}
      position={1}
      total={1}
      query=""
      onOpen={vi.fn()}
      selectable={false}
      selected={false}
      onSelect={vi.fn()}
      columns={new Set(['fees', 'activity'] as const)}
      simpleMode
      {...props}
    />
  );
}

describe('the cash strip', () => {
  it('keeps its four cells and adds Hands and the result in big blinds', () => {
    const view = render(
      <PlayerTableButton
        table={seat({ stack: 126.4, buyIn: 400, bigBlind: 2, handsPlayed: 1203 })}
        onWatch={vi.fn()}
      />
    );
    expect(view.container.querySelectorAll('.player-field > b')).toHaveLength(4);
    const extra = view.container.querySelector('.player-extra')!;
    expect(extra).toHaveTextContent('Hands1,203BB Result-136.8 BB');
    expect(within(extra as HTMLElement).getByText('BB Result').parentElement).toHaveAttribute(
      'data-tone',
      'down'
    );
    expect(view.getByRole('button').getAttribute('aria-description')).toContain(
      'Hands 1,203, BB Result -136.8 BB'
    );
  });
  it('prints a dash for what is not known, never a zero', () => {
    // A diamond cash table has no In For.
    const view = render(<PlayerTableButton table={seat({ stack: 50 })} onWatch={vi.fn()} />);
    expect(view.getByText('In For').parentElement).toHaveTextContent('In For-');
    expect(view.container.querySelector('.player-extra')).toHaveTextContent('Hands-BB Result-');
  });
  it('tags a player who is sitting out, beside the table name', () => {
    const view = render(<PlayerTableButton table={seat({ sittingOut: true })} onWatch={vi.fn()} />);
    const tag = view.getByText('Sitting Out');
    expect(tag).toHaveClass('player-tag');
    expect(tag.closest('.player-game')).not.toBeNull();
    view.rerender(<PlayerTableButton table={seat({ sittingOut: false })} onWatch={vi.fn()} />);
    expect(view.queryByText('Sitting Out')).toBeNull();
  });
  /* Dan, 2027-01-01: "TITLE FIRST LINE, BUY IN 2ND LINE, CURRENT LEVEL 3RD
     LINE"; no NLH, no table number. */
  it('prints a tournament title, its buy-in and its level, a line each', () => {
    const view = render(
      <PlayerTableButton
        table={seat({
          tournament_id: 'ev',
          is_tournament: true,
          name: '20 Chip Bounty (NLH) - Table 28',
          stakes: '150/300',
          entry: 20,
          level: 8,
        })}
        onWatch={vi.fn()}
      />
    );
    const game = view.container.querySelector('.player-game')!;
    expect(game.firstChild).toHaveTextContent('20 Chip Bounty');
    expect([...game.querySelectorAll('.player-term')].map((line) => line.textContent)).toEqual([
      'Buy-In: 20',
      'Level 8',
    ]);
    expect(game.textContent).not.toMatch(/NLH|Table|150/);
    view.rerender(
      <PlayerTableButton
        table={seat({
          tournament_id: 'ev',
          is_tournament: true,
          name: 'Afternoon Free Buy (NLH) - Table 30',
          entry: 0,
          level: 1,
        })}
        onWatch={vi.fn()}
      />
    );
    expect(view.container.querySelector('.player-game')).toHaveTextContent(
      'Afternoon Free BuyBuy-In: Free BuyLevel 1'
    );
  });
  it('gives a tournament strip no second row', () => {
    const view = render(
      <PlayerTableButton
        table={seat({ tournament_id: 'ev', is_tournament: true, sittingOut: true })}
        onWatch={vi.fn()}
      />
    );
    expect(view.container.querySelector('.player-extra')).toBeNull();
    expect(view.queryByText('Sitting Out')).toBeNull();
  });
});

describe('a member on several cash tables', () => {
  const tables = [
    seat({ table_id: 'a', name: 'NLH Classic', stack: 512.25, buyIn: 400 }),
    seat({ table_id: 'b', name: 'PLO5 Action', stack: 918.5, buyIn: 1000 }),
  ];
  it('gets one roll-up above a strip for each table, and one Watch Table key', () => {
    const onWatch = vi.fn();
    const view = card({ live: { seated: true, online: true, tables }, onWatch });
    const rollup = view.container.querySelector('.member-rollup')!;
    expect(rollup).toHaveTextContent(
      'Tables2Total Stack1,430.75Total In For1,400.00Total Result+30.75'
    );
    expect(within(rollup as HTMLElement).getByText('Total Result').parentElement).toHaveAttribute(
      'data-tone',
      'up'
    );
    const strips = view.container.querySelectorAll('button.member-seated--table');
    expect(strips).toHaveLength(2);
    expect(
      rollup.compareDocumentPosition(strips[0]) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(view.container.querySelectorAll('.player-watch')).toHaveLength(1);
    fireEvent.click(strips[1]);
    expect(onWatch).toHaveBeenCalledWith(tables[1], { userId: 'u-1', name: 'Rita' });
  });
  it('shows the tables without a roll-up when a figure is missing', () => {
    const view = card({
      live: { seated: true, online: true, tables: [tables[0], seat({ table_id: 'd', stack: 5 })] },
    });
    expect(view.container.querySelector('.member-rollup')).toBeNull();
    expect(view.container.querySelectorAll('button.member-seated--table')).toHaveLength(2);
  });
});

describe('the location strip', () => {
  it('is a button that opens the named table a member is watching', () => {
    const onWatch = vi.fn();
    const watching = where({
      area: 'Club Arena',
      page: 'Watching A Table',
      tableId: 't-2',
      tableName: 'PLO Madness \u00b7 0.50/1',
    });
    const view = render(<PlayerLocationStrip location={watching} onWatch={onWatch} />);
    const button = view.getByRole('button', {
      name: 'Watch Table, Watching PLO Madness \u00b7 0.50/1',
    });
    expect(button).toHaveClass('member-location', 'member-location--watch');
    fireEvent.click(button);
    expect(onWatch).toHaveBeenCalledTimes(1);
  });
  it('stays a plain strip without a table name', () => {
    const view = render(
      <PlayerLocationStrip
        location={where({ area: 'Club Arena', page: 'Watching A Table' })}
        onWatch={vi.fn()}
      />
    );
    expect(view.queryByRole('button')).toBeNull();
    expect(view.container.querySelector('.member-location strong')).toHaveTextContent(
      'Club Arena \u00b7 Watching A Table'
    );
  });
  it('prints the detail and the Currently Viewing label', () => {
    const view = render(<PlayerLocationStrip location={where({ detail: '1v1 Match' })} />);
    const strip = view.container.querySelector('.member-location')!;
    expect(strip.querySelector('small')).toHaveTextContent('Currently Viewing');
    expect(strip.querySelector('strong')).toHaveTextContent(
      'World Hub \u00b7 Trivia \u00b7 1v1 Match'
    );
    expect(strip).not.toHaveAttribute('data-idle');
  });
  it('dims the lamp and says for how long when idle', () => {
    const view = render(<PlayerLocationStrip location={where({ idleSeconds: 260 })} />);
    const strip = view.container.querySelector('.member-location')!;
    expect(strip).toHaveAttribute('data-idle');
    expect(strip.querySelector('small')).toHaveTextContent('Idle 4m');
    const css = readFileSync(
      resolve(__dirname, '../../src/components/club/PlayerCards.css'),
      'utf8'
    );
    expect(css).toMatch(/\.member-location\[data-idle\]::before \{\s*background: #7190aa;/);
  });

  // Dan, 2026-12-31: with the page pinned to the far right edge of a wide
  // card, the strip read as "Currently Viewing" and nothing else.
  it('prints the page beside the label, never at the far edge of the strip', () => {
    const css = readFileSync(
      resolve(__dirname, '../../src/components/club/PlayerCards.css'),
      'utf8'
    );
    const rule = css.match(/\.member-location strong \{[^}]*\}/)?.[0] ?? '';
    expect(rule).toMatch(/text-align: left;/);
    expect(rule).not.toMatch(/text-align: right/);
  });
});

describe('a card and where its member is', () => {
  it('asks the page to open the table an online member is watching', () => {
    const onWatchLocation = vi.fn();
    card({
      where: where({
        area: 'Club Arena',
        page: 'Watching A Table',
        tableId: 't-2',
        tableName: 'PLO Madness \u00b7 0.50/1',
      }),
      onWatchLocation,
    });
    fireEvent.click(screen.getByRole('button', { name: /^Watch Table, Watching PLO Madness/ }));
    expect(onWatchLocation).toHaveBeenCalledWith('t-2');
  });
  it("adds an offline member's last page to the Seen line, with no strip", () => {
    const view = card(
      { where: where({ area: 'Club Arena', page: 'Cashier', online: false }) },
      { is_online: false }
    );
    expect(view.container.querySelector('.member-location')).toBeNull();
    expect(view.container.querySelector('.member-seen')).toHaveAttribute(
      'aria-label',
      'Seen 5 Mins Ago \u00b7 Cashier'
    );
    expect(
      [...view.container.querySelectorAll('.member-seen__parts > span')].map((e) => e.textContent)
    ).toEqual(['Seen 5 Mins Ago', 'Cashier']);
  });
  it('prints the plain Seen line when no location is stored or the club hides it', () => {
    const view = card({}, { is_online: false });
    expect(view.container.querySelector('.member-seen')).toHaveTextContent(/^Seen 5 Mins Ago$/);
    expect(view.container.querySelector('.member-seen__parts')).toBeNull();
    expect(view.container.querySelector('.member-location')).toBeNull();
  });
  it('shows no strip for a report that is no longer current', () => {
    const view = card({ where: where({ online: false }) });
    expect(view.container.querySelector('.member-location')).toBeNull();
  });
});

describe('Needs Attention tags', () => {
  it('prints each tag on the card in its ink', () => {
    const view = card({
      live: { seated: true, online: true, tables: [seat({ stack: 10, buyIn: 400, bigBlind: 1 })] },
      attention: 'stuck,just_sat',
    });
    const tags = [...view.container.querySelectorAll('.member-flags > .player-tag')];
    expect(tags.map((tag) => [tag.textContent, tag.getAttribute('data-tone')])).toEqual([
      ['Stuck', 'danger'],
      ['Just Sat', 'live'],
    ]);
  });
  it('prints none without a key', () => {
    const view = card({ where: where() });
    expect(view.container.querySelector('.member-flags')).toBeNull();
  });
  it('uses the error ink for Stuck and no yellow anywhere in the card sheet', () => {
    const css = readFileSync(
      resolve(__dirname, '../../src/components/club/PlayerCards.css'),
      'utf8'
    );
    expect(css).toMatch(
      /\.player-tag\[data-tone='danger'\] \{\s*border-color: #f02849;\s*color: #ff5b6e;/
    );
    expect(css).not.toMatch(/#ffd700|#ffe98a|gold|yellow/i);
    expect(css).not.toContain(':hover');
  });
});
