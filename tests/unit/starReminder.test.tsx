/**
 * A star on a scheduled tournament is a reminder (owner, 2026-12-31).
 * Covers: when the notifications prompt shows and when it does not, that only
 * a scheduled tournament's star wears the bell (never a Sit N Go, a Spin or a
 * cash game), and the one-time announcement line.
 */
import { useState } from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/lib/pushClient', () => ({
  enablePush: vi.fn(async () => ({ ok: true })),
  hasLocalSubscription: vi.fn(async () => false),
  isIos: vi.fn(() => false),
  isIosStandalonePwa: vi.fn(() => false),
  isWebPushSupported: vi.fn(() => true),
  notificationPermission: vi.fn(() => 'default'),
}));
vi.mock('../../src/hooks/useSpinTierAvailability', () => ({
  useSpinTierAvailability: () => ({ can_draw_100x: false }),
}));
vi.mock('../../src/services/tableWarmup', () => ({
  observeLobbyTableWarmups: vi.fn(() => () => {}),
  warmTable: vi.fn(),
}));

import LobbyTable from '../../src/components/lobby/LobbyTable';
import StarReminderNotice from '../../src/components/lobby/StarReminderNotice';
import {
  cashEntry,
  tournamentEntry,
  type LobbyEntry,
  type LobbyTableRow,
  type LobbyTournamentRow,
} from '../../src/components/lobby/lobbyEntries';
import {
  STAR_REMINDER_ANNOUNCEMENT,
  STAR_REMINDER_ASK,
  STAR_REMINDER_BLOCKED,
  STAR_REMINDER_ENABLED,
  STAR_REMINDER_INSTALL,
  STAR_REMINDER_LABEL,
  offerStarReminderPrompt,
  resetStarReminderPromptForTests,
  starGetsReminder,
  starReminderPromptFor,
  type StarReminderDeps,
  type StarReminderDevice,
} from '../../src/components/lobby/starReminder';

const noDevice: StarReminderDevice = {
  supported: true,
  iosNeedsInstall: false,
  permission: 'default',
  subscribed: false,
};
function deps(device: Partial<StarReminderDevice> = {}, over: Partial<StarReminderDeps> = {}) {
  return {
    readDevice: vi.fn(async () => ({ ...noDevice, ...device })),
    enable: vi.fn(async () => ({ ok: true })),
    permission: vi.fn(() => 'granted' as const),
    ...over,
  } satisfies StarReminderDeps;
}
function toastDoor() {
  return { showToast: vi.fn() };
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  resetStarReminderPromptForTests();
});
afterEach(cleanup);

describe('which stars carry a reminder', () => {
  it('only a scheduled tournament does', () => {
    expect(starGetsReminder('mtt')).toBe(true);
    for (const kind of ['sng', 'spin', 'cash', 'unknown', undefined] as const) {
      expect(starGetsReminder(kind)).toBe(false);
    }
  });
});

describe('the notifications prompt decision', () => {
  const base = { kind: 'mtt' as const, on: true, alreadyOffered: false, device: noDevice };
  it('asks when a tournament star turns on and this device is not enrolled', () => {
    expect(starReminderPromptFor(base)).toBe('ask');
  });
  it('asks when permission was granted but no subscription exists', () => {
    expect(starReminderPromptFor({ ...base, device: { ...noDevice, permission: 'granted' } })).toBe(
      'ask'
    );
  });
  it('says nothing when the device is enrolled', () => {
    expect(
      starReminderPromptFor({
        ...base,
        device: { ...noDevice, permission: 'granted', subscribed: true },
      })
    ).toBe('none');
  });
  it('says nothing when the star turns off, or was already offered this session', () => {
    expect(starReminderPromptFor({ ...base, on: false })).toBe('none');
    expect(starReminderPromptFor({ ...base, alreadyOffered: true })).toBe('none');
  });
  it('never speaks for a cash game, a Sit N Go or a Spin', () => {
    for (const kind of ['cash', 'sng', 'spin', 'unknown'] as const) {
      expect(starReminderPromptFor({ ...base, kind })).toBe('none');
    }
  });
  it('reports a browser block instead of asking', () => {
    expect(starReminderPromptFor({ ...base, device: { ...noDevice, permission: 'denied' } })).toBe(
      'blocked'
    );
  });
  it('tells an iPhone browser tab to install, and stays quiet where push cannot exist', () => {
    const unsupported = { ...noDevice, supported: false, permission: 'unsupported' as const };
    expect(
      starReminderPromptFor({ ...base, device: { ...unsupported, iosNeedsInstall: true } })
    ).toBe('install');
    expect(starReminderPromptFor({ ...base, device: unsupported })).toBe('none');
  });
});

describe('offering the prompt through the Toast layer', () => {
  it('shows the prompt with a Turn On action that runs the existing enrolment', async () => {
    const toast = toastDoor();
    const d = deps();
    expect(await offerStarReminderPrompt(toast, 'mtt', true, d)).toBe('ask');
    expect(toast.showToast).toHaveBeenCalledTimes(1);
    const [message, type, , , , action] = toast.showToast.mock.calls[0];
    expect(message).toBe(STAR_REMINDER_ASK);
    expect(type).toBe('info');
    expect(action.label).toBe('Turn On');
    expect(d.enable).not.toHaveBeenCalled();

    action.onAction();
    // Called inside the tap, before anything is awaited (the iOS gesture rule).
    expect(d.enable).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(toast.showToast).toHaveBeenCalledTimes(2));
    expect(toast.showToast.mock.calls[1][0]).toBe(STAR_REMINDER_ENABLED);
    expect(toast.showToast.mock.calls[1][1]).toBe('success');
  });

  it('is shown once per session, however many tournaments are starred', async () => {
    const toast = toastDoor();
    const d = deps();
    await offerStarReminderPrompt(toast, 'mtt', true, d);
    expect(await offerStarReminderPrompt(toast, 'mtt', true, d)).toBe('none');
    expect(toast.showToast).toHaveBeenCalledTimes(1);
    // A reload in the same session does not ask again.
    expect(sessionStorage.getItem('ca_star_reminder_prompt_offered')).toBe('1');
  });

  it('two stars tapped together ask once', async () => {
    const toast = toastDoor();
    const d = deps();
    await Promise.all([
      offerStarReminderPrompt(toast, 'mtt', true, d),
      offerStarReminderPrompt(toast, 'mtt', true, d),
    ]);
    expect(toast.showToast).toHaveBeenCalledTimes(1);
  });

  it('does not read the device or speak for a cash star, a Spin, a Sit N Go or an unstar', async () => {
    const toast = toastDoor();
    const d = deps();
    expect(await offerStarReminderPrompt(toast, 'cash', true, d)).toBe('none');
    expect(await offerStarReminderPrompt(toast, 'spin', true, d)).toBe('none');
    expect(await offerStarReminderPrompt(toast, 'sng', true, d)).toBe('none');
    expect(await offerStarReminderPrompt(toast, 'mtt', false, d)).toBe('none');
    expect(d.readDevice).not.toHaveBeenCalled();
    expect(toast.showToast).not.toHaveBeenCalled();
  });

  it('an enrolled device is not asked, and is not counted as offered', async () => {
    const toast = toastDoor();
    await offerStarReminderPrompt(
      toast,
      'mtt',
      true,
      deps({ permission: 'granted', subscribed: true })
    );
    expect(toast.showToast).not.toHaveBeenCalled();
    expect(await offerStarReminderPrompt(toast, 'mtt', true, deps())).toBe('ask');
  });

  it('a blocked browser is told once, with no action and no loop', async () => {
    const toast = toastDoor();
    const d = deps({ permission: 'denied' });
    expect(await offerStarReminderPrompt(toast, 'mtt', true, d)).toBe('blocked');
    expect(toast.showToast.mock.calls[0][0]).toBe(STAR_REMINDER_BLOCKED);
    expect(toast.showToast.mock.calls[0][5]).toBeUndefined();
    expect(await offerStarReminderPrompt(toast, 'mtt', true, d)).toBe('none');
    expect(toast.showToast).toHaveBeenCalledTimes(1);
    expect(d.enable).not.toHaveBeenCalled();
  });

  it('an iPhone browser tab is told to install first', async () => {
    const toast = toastDoor();
    await offerStarReminderPrompt(
      toast,
      'mtt',
      true,
      deps({ supported: false, iosNeedsInstall: true, permission: 'unsupported' })
    );
    expect(toast.showToast.mock.calls[0][0]).toBe(STAR_REMINDER_INSTALL);
  });

  it('refusing the browser dialog after Turn On reports the block, once', async () => {
    const toast = toastDoor();
    const d = deps(
      {},
      {
        enable: vi.fn(async () => ({ ok: false, error: 'Permission Was Not Granted' })),
        permission: vi.fn(() => 'denied' as const),
      }
    );
    await offerStarReminderPrompt(toast, 'mtt', true, d);
    toast.showToast.mock.calls[0][5].onAction();
    await vi.waitFor(() => expect(toast.showToast).toHaveBeenCalledTimes(2));
    expect(toast.showToast.mock.calls[1][0]).toBe(STAR_REMINDER_BLOCKED);
  });

  it('a device read that throws never reaches the player or the star', async () => {
    const toast = toastDoor();
    const d = deps(
      {},
      {
        readDevice: vi.fn(async () => {
          throw new Error('storage refused');
        }),
      }
    );
    await expect(offerStarReminderPrompt(toast, 'mtt', true, d)).resolves.toBe('none');
    expect(toast.showToast).not.toHaveBeenCalled();
  });

  it('no prompt text carries an em dash', () => {
    for (const text of [
      STAR_REMINDER_ASK,
      STAR_REMINDER_BLOCKED,
      STAR_REMINDER_INSTALL,
      STAR_REMINDER_ENABLED,
      STAR_REMINDER_ANNOUNCEMENT,
      STAR_REMINDER_LABEL,
    ]) {
      expect(text).not.toContain('\u2014');
    }
  });
});

const club = 'star-reminder-club';
function event(id: string, kind: 'mtt' | 'spin' | 'sng') {
  return tournamentEntry(
    {
      id,
      name: id,
      game_type: 'NLH',
      format_contract: kind === 'mtt' ? 'mtt-v2' : kind === 'spin' ? 'spin-v1' : 'sng-v1',
      current_players: 1,
      max_players: kind === 'mtt' ? null : 3,
      buy_in_amount: 10,
      buy_in_fee: 0,
      status: 'REGISTERING',
      start_time: new Date(Date.now() + 60_000).toISOString(),
    } as LobbyTournamentRow,
    kind
  );
}
function Board({
  entries,
  category,
  initial,
}: {
  entries: LobbyEntry[];
  category: 'MTT' | 'SPIN' | 'SNG' | 'HOLDEM';
  initial: string[];
}) {
  const [favorites, setFavorites] = useState(new Set(initial));
  return (
    <MemoryRouter>
      <LobbyTable
        entries={entries}
        category={category}
        clubId={club}
        selectedId={null}
        onSelect={vi.fn()}
        onActivate={vi.fn()}
        ctx={{
          waitlistedIds: new Set(),
          seatedIds: new Set(),
          registeredIds: new Set(),
          favoriteIds: favorites,
          onToggleFavorite: (id, next) =>
            setFavorites((previous) => {
              const updated = new Set(previous);
              if (next) updated.add(id);
              else updated.delete(id);
              return updated;
            }),
        }}
      />
    </MemoryRouter>
  );
}
function stars(id: string) {
  return [...document.querySelectorAll(`tr[data-id="${id}"] .lt-fav`)] as HTMLElement[];
}

describe('the bell mark on a starred tournament', () => {
  it('a starred scheduled tournament wears the bell and says so; unstarred does not', () => {
    render(
      <Board
        entries={[event('nightly', 'mtt'), event('other', 'mtt')]}
        category="MTT"
        initial={['nightly']}
      />
    );
    const on = stars('nightly');
    expect(on.length).toBeGreaterThan(0);
    for (const star of on) {
      expect(star.getAttribute('aria-label')).toBe('Remove From Favorites');
      expect(star.getAttribute('aria-description')).toBe(STAR_REMINDER_LABEL);
      expect(star.getAttribute('title')).toContain(STAR_REMINDER_LABEL);
      const bell = within(star).getByTestId('star-reminder-bell');
      expect(bell.getAttribute('src')).toContain('images/notification-bell-trimmed.png');
    }
    for (const star of stars('other')) {
      expect(star.getAttribute('aria-description')).toBeNull();
      expect(within(star).queryByTestId('star-reminder-bell')).toBeNull();
    }
  });

  it('the bell arrives with the star and leaves with it', () => {
    render(<Board entries={[event('nightly', 'mtt')]} category="MTT" initial={[]} />);
    expect(screen.queryAllByTestId('star-reminder-bell')).toHaveLength(0);
    fireEvent.click(stars('nightly')[0]);
    expect(screen.queryAllByTestId('star-reminder-bell').length).toBeGreaterThan(0);
    fireEvent.click(stars('nightly')[0]);
    expect(screen.queryAllByTestId('star-reminder-bell')).toHaveLength(0);
  });

  it.each([
    ['a Sit N Go', 'sng', 'SNG'],
    ['a Spin', 'spin', 'SPIN'],
  ] as const)('%s never wears the bell, starred or not', (_name, kind, category) => {
    render(
      <Board entries={[event('seat-first', kind)]} category={category} initial={['seat-first']} />
    );
    const on = stars('seat-first');
    expect(on.length).toBeGreaterThan(0);
    for (const star of on) {
      expect(star.classList.contains('is-on')).toBe(true);
      expect(star.getAttribute('aria-description')).toBeNull();
      expect(star.getAttribute('title')).toBe('Remove From Favorites');
    }
    expect(screen.queryAllByTestId('star-reminder-bell')).toHaveLength(0);
  });

  it('a starred cash game never wears the bell', () => {
    const cash = cashEntry({
      id: 'cash-1',
      name: 'cash-1',
      game_type: 'NLH',
      small_blind: 1,
      big_blind: 2,
      max_players: 6,
      current_players: 2,
      status: 'running',
    } as unknown as LobbyTableRow);
    render(<Board entries={[cash]} category="HOLDEM" initial={['cash-1']} />);
    expect(stars('cash-1').length).toBeGreaterThan(0);
    expect(screen.queryAllByTestId('star-reminder-bell')).toHaveLength(0);
  });
});

describe('the bell is large enough to read at phone width', () => {
  /* jsdom has no layout, so this pins the rule that was measured in a real
     browser at 320, 375, 393, 430, 768 and 1280px (2026-12-31): the bell stands
     beside the star, never on it, at 18px or more, and nothing here is able to
     move the star or grow the row. */
  const sheet = readFileSync(
    resolve(process.cwd(), 'src/components/lobby/PremiumMttRows.css'),
    'utf8'
  );
  const rule =
    /\.has-premium-chassis tbody tr\[data-mtt-artwork\] \+ tr\[data-id\] \.lt-fav__bell \{([^}]*)\}/.exec(
      sheet
    )?.[1];

  it('stands beside the star on the illustrated tournament rows, 18px or wider', () => {
    expect(rule).toBeTruthy();
    expect(rule).toContain('right: calc(100% + 1px);');
    expect(rule).toMatch(/width: clamp\(18px, 5cqw, 26px\);/);
    expect(rule).toContain('top: 50%;');
  });
  it('is out of the flow, so the star and the row keep their size', () => {
    const base = readFileSync(
      resolve(process.cwd(), 'src/components/lobby/LobbyTable.css'),
      'utf8'
    );
    expect(/\.lt-fav__bell \{[^}]*position: absolute;/.test(base)).toBe(true);
    expect(rule).not.toMatch(/position:|margin|padding|height:/);
  });
  it('glows blue, never yellow or gold', () => {
    expect(rule).toContain('#46adff99');
    expect(rule).not.toMatch(/gold|yellow|#ff[cde]/i);
  });
});

describe('the one-time announcement', () => {
  it('shows the line until dismissed, then stays dismissed for that player', () => {
    const first = render(<StarReminderNotice />);
    expect(screen.getByRole('note').textContent).toContain(STAR_REMINDER_ANNOUNCEMENT);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss Reminder Tip' }));
    expect(screen.queryByRole('note')).toBeNull();
    first.unmount();
    // A later visit reads the remembered dismissal.
    render(<StarReminderNotice />);
    expect(screen.queryByRole('note')).toBeNull();
  });
});
