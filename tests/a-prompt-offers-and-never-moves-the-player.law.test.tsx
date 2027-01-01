/**
 * LAW: A PROMPT OFFERS, AND NEVER MOVES THE PLAYER (2026-12-31).
 *
 * Two prompts tell a player what they can play: "Up Next" on the tournament
 * result card, and the one toast about a free or small event five minutes from
 * its start. CLAUDE.md 10.6 rule 2 (Dan: "YOU CAN NEVER EVER AUTO CHANGE TABLES
 * FOR A USER, THEY MUST CHANGE IT BY THEM SELF") binds both: neither may
 * navigate, register, buy a seat or switch a table without the player's own
 * tap, and the tap opens the event's details page, where Register still asks.
 *
 * The same day's root causes are pinned here too: the starting-soon read asks
 * for the player's unions as well as their clubs, and the signals the nudge
 * reads for "facing action" are the ones the table paints.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const { USER } = vi.hoisted(() => ({ USER: '11111111-2222-4333-8444-555555555555' }));
const EVENT = '8c5474fd-f1e6-4112-91f9-6d6e8af4c842';
const NEXT = '9d5474fd-f1e6-4112-91f9-6d6e8af4c843';

const readUpNextEvents = vi.fn();
vi.mock('../src/services/upNextEventsFeed', () => ({
  readUpNextEvents: (...args: unknown[]) => readUpNextEvents(...args),
}));
vi.mock('../src/lib/authUtils', () => ({ readLocalSession: () => ({ userId: USER }) }));
vi.mock('../src/utils/errorReporter', () => ({ reportError: vi.fn() }));

import UpNextEvents from '../src/components/tournament/UpNextEvents';
import { startingSoonScopeFilter } from '../src/lib/startingSoonNudge';

const read = (rel: string) => readFileSync(resolve(__dirname, '..', rel), 'utf8');
/** Comments out, so a rule written in prose is never read as code. */
const code = (rel: string) =>
  read(rel)
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/^\s*\/\/.*$/gm, '');

const PURE = ['src/lib/upNextEvents.ts', 'src/lib/startingSoonNudge.ts'];
const FEED = 'src/services/upNextEventsFeed.ts';
const MUTE = 'src/services/startingSoonNudgeMute.ts';
const LINE = 'src/components/tournament/UpNextEvents.tsx';
const CARD = 'src/components/tournament/TournamentRankingCard.tsx';
const RAIL = 'src/components/tournament/TournamentStartingTicker.tsx';

afterEach(() => {
  cleanup();
  readUpNextEvents.mockReset();
  document.body.removeAttribute('data-ca-live-tables');
});

describe('Up Next on the result card', () => {
  const offer = {
    id: NEXT,
    name: '3 chip turbo (NLH)',
    price: 3,
    startsAtMs: Date.now() + 12 * 60_000,
    lateRegistration: false,
  };
  const mount = (onOpen = vi.fn()) => {
    render(
      <UpNextEvents
        tournamentId={EVENT}
        userId={USER}
        playedPrice={10}
        formatPrice={(n) => `${n} Chips`}
        onOpen={onOpen}
      />
    );
    return onOpen;
  };

  it('shows the event and leaves only when the player taps it, for its details page', async () => {
    readUpNextEvents.mockResolvedValue([offer]);
    const onOpen = mount();
    const button = await screen.findByRole('button', { name: /3 Chip Turbo/ });
    expect(button.textContent).toContain('Buy-In 3 Chips');
    expect(button.textContent).toMatch(/Starts In 1[12] Min/);
    expect(screen.getByText('Up Next')).toBeTruthy();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(onOpen).not.toHaveBeenCalled();
    fireEvent.click(button);
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledWith(`/tournaments/${NEXT}`);
  });

  it('says nothing when nothing is available, when the read fails, or for another player', async () => {
    readUpNextEvents.mockResolvedValue([]);
    mount();
    await waitFor(() => expect(readUpNextEvents).toHaveBeenCalled());
    expect(screen.queryByText('Up Next')).toBeNull();
    cleanup();
    readUpNextEvents.mockRejectedValue(new Error('offline'));
    mount();
    await waitFor(() => expect(readUpNextEvents).toHaveBeenCalledTimes(2));
    expect(screen.queryByText('Up Next')).toBeNull();
    cleanup();
    readUpNextEvents.mockClear();
    render(
      <UpNextEvents
        tournamentId={EVENT}
        userId="99999999-2222-4333-8444-555555555555"
        formatPrice={String}
        onOpen={vi.fn()}
      />
    );
    expect(readUpNextEvents).not.toHaveBeenCalled();
  });

  it('is not shown over a table the player is still playing', async () => {
    document.body.setAttribute('data-ca-live-tables', '1');
    readUpNextEvents.mockResolvedValue([offer]);
    mount();
    await waitFor(() => expect(readUpNextEvents).toHaveBeenCalled());
    expect(screen.queryByText('Up Next')).toBeNull();
  });
});

describe('neither prompt can act for the player', () => {
  it('the choice, the read and the mute read have no way to navigate, register or seat', () => {
    for (const file of [...PURE, FEED, MUTE]) {
      const src = code(file);
      expect(src, file).not.toMatch(
        /\bnavigate\s*\(|useNavigate|location\.(?:href|assign|replace)|history\./
      );
      expect(src, file).not.toMatch(
        /\.rpc\s*\(|\.insert\s*\(|\.update\s*\(|\.upsert\s*\(|\.delete\s*\(/
      );
      expect(src, file).not.toMatch(
        /setActiveIndex|fn_register|registerFor|register\s*\(|buyIn\s*\(|TournamentService/
      );
    }
  });

  it('the line on the card leaves through onOpen from a click and nothing else', () => {
    const src = code(LINE);
    expect(src).not.toMatch(/\bnavigate\s*\(|useNavigate|location\.|\.rpc\s*\(|setActiveIndex/);
    expect(src.match(/onOpen\s*\(/g)).toHaveLength(1);
    expect(src).toMatch(/onClick=\{\(\) => onOpen\(upNextPath\(offer\)\)\}/);
    // No effect, timer or promise may call it.
    for (const block of src.split('useEffect(').slice(1)) {
      expect(block.slice(0, block.indexOf('}, ['))).not.toContain('onOpen');
    }
  });

  it('the card wires it to dismiss and navigate only inside that tap', () => {
    const src = code(CARD);
    const at = src.indexOf('<UpNextEvents');
    expect(at).toBeGreaterThan(0);
    const element = src.slice(at, src.indexOf('/>', at));
    expect(element).toMatch(/onOpen=\{\(path\) => \{\s*dismiss\(\);\s*navigate\(path\);\s*\}\}/);
    expect(src.slice(at - 80, at)).toContain('!rematch');
  });

  it('the toast opens the event only from its own button', () => {
    const src = code(RAIL);
    const start = src.indexOf('const offerStartingSoonNudge');
    const body = src.slice(start, src.indexOf('[navigate]', start));
    expect(start).toBeGreaterThan(0);
    expect(body.match(/navigate\s*\(/g)).toHaveLength(1);
    expect(body).toMatch(/onAction: \(\) => navigate\(path\)/);
    expect(body).toContain("actionLabel: 'View'");
    expect(body).toMatch(/const path = `\/tournaments\/\$\{pick\.tournamentId\}`/);
    expect(body).toContain('isFacingAction()');
    expect(body).toContain('readStartingSoonMuted');
    expect(body).not.toMatch(/\.rpc\s*\(|setActiveIndex|\/table\//);
    // It goes through the one Toast door, never a popup of its own.
    expect(body).toContain("masterBus.emit('SHOW_TOAST'");
  });

  it('the signals read as facing action are the ones the table paints', () => {
    expect(read('src/components/table/ActionPanel.tsx')).toContain("' action-panel--active'");
    expect(read('src/components/table/TableTabBar.tsx')).toContain("'table-tab-bar__tab--turn'");
    const src = read('src/lib/startingSoonNudge.ts');
    expect(src).toContain('.action-panel--active');
    expect(src).toContain('.table-tab-bar__tab--turn');
  });
});

describe('the starting-soon read reaches a union player', () => {
  it('asks for the player clubs and the unions those clubs play in', () => {
    expect(startingSoonScopeFilter([USER], [EVENT])).toBe(
      `club_id.in.(${USER}),union_id.in.(${EVENT})`
    );
    expect(startingSoonScopeFilter([USER], [])).toBe(`club_id.in.(${USER})`);
    // Anything that is not an id never reaches the filter text.
    expect(startingSoonScopeFilter([USER, 'x),or(id.neq.1'], ['nope'])).toBe(
      `club_id.in.(${USER})`
    );
  });

  it('the starting-soon query uses that scope and the scope reads union_clubs', () => {
    const src = code(RAIL);
    const upcoming = src.slice(
      src.indexOf('const upcomingRows'),
      src.indexOf('const overlayPromise')
    );
    expect(upcoming).toContain('upcomingRows.or(startingSoonScopeFilter(clubIds, unionIds))');
    expect(upcoming).toMatch(/unionIds\.length > 0\s*\?/);
    expect(src).toMatch(
      /\.from\('union_clubs'\)\s*\.select\('union_id'\)\s*\.in\('club_id', ids\)/
    );
  });
});
