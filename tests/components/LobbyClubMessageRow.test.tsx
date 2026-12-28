import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { LobbyClubMessageRow } from '../../src/components/lobby/LobbyClubMessageRow';
import { useClubMessageStore } from '../../src/stores/useClubMessageStore';

/*
  Dan 2026-12-06: "Under the Player Wallet Balance should be a space for the
  Club Message, the spot that the club owner can manually add any message for
  all players to see when they log in", and "Club Message should be under the
  KingFish profile, for union and club owners. Co owners, and admins can change
  this message at any time as well and should have full access to this."
*/

afterEach(() => {
  cleanup();
  useClubMessageStore.setState({ editor: null, saved: {}, access: {} });
});

describe('the Club Message row under the Player Wallet Balance', () => {
  it('shows every player the message, with nothing to tap', () => {
    render(<LobbyClubMessageRow userId="p1" clubId="kings" message="double rakeback tonight" />);
    expect(screen.getByRole('note', { name: 'Club Message' })).toBeTruthy();
    expect(
      screen.getByRole('note').querySelector('.lobby-icon--message')?.getAttribute('aria-hidden')
    ).toBe('true');
    expect(screen.getByText('Double Rakeback Tonight')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('never shows a player an empty row', () => {
    const { container } = render(<LobbyClubMessageRow userId="p1" clubId="kings" message="  " />);
    expect(container.firstChild).toBeNull();
  });

  it('gives staff the row even while it is empty, and a tap opens the one editor', () => {
    render(
      <LobbyClubMessageRow
        userId="o1"
        clubId="kings"
        clubName="KINGS CLUB"
        message={null}
        canEdit
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Write Club Message' }));
    expect(useClubMessageStore.getState().editor).toEqual({
      clubId: 'kings',
      clubName: 'KINGS CLUB',
    });
  });

  it('lets a union owner the server vouches for edit, though the lobby does not know them as staff', () => {
    useClubMessageStore.getState().recordAccess('u1', 'kings', true);
    render(<LobbyClubMessageRow userId="u1" clubId="kings" message="Hello" />);
    expect(screen.getByRole('button', { name: 'Edit Club Message' })).toBeTruthy();
    cleanup();
    // The same answer for somebody else's account opens nothing.
    render(<LobbyClubMessageRow userId="p2" clubId="kings" message="Hello" />);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('shows a message saved this session at once, and a cleared one disappears for players', () => {
    const { rerender } = render(<LobbyClubMessageRow userId="p1" clubId="kings" message="Old" />);
    useClubMessageStore.getState().recordSaved('kings', 'New Words');
    rerender(<LobbyClubMessageRow userId="p1" clubId="kings" message="Old" />);
    expect(screen.getByText('New Words')).toBeTruthy();
    useClubMessageStore.getState().recordSaved('kings', null);
    rerender(<LobbyClubMessageRow userId="p1" clubId="kings" message="Old" />);
    expect(screen.queryByRole('note')).toBeNull();
  });
});

describe('the Club Message door in the menu and its one editor', () => {
  const read = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8');
  const MENU = read('src/components/navigation/HamburgerMenu.tsx');
  const HOST = read('src/components/club/ClubMessageEditorHost.tsx');
  const APP = read('src/App.tsx');

  it('sits under the profile card, above the arena context, behind the write rule', () => {
    const profileAt = MENU.indexOf('className={styles.profilePlate}');
    const doorAt = MENU.indexOf('aria-label="Open Club Message"');
    const contextAt = MENU.indexOf('className={styles.contextDeck}');
    expect(doorAt).toBeGreaterThan(profileAt);
    expect(contextAt).toBeGreaterThan(doorAt);
    expect(MENU).toContain('{canWriteClubMessage && workspace.clubUUID && (');
    // Staff by role, or whoever the server vouches for (a union owner).
    expect(MENU).toContain('isClubStaff(clubRole) || clubMessageServerAccess === true');
    expect(MENU).toContain("supabase.rpc('fn_get_club_entry_message'");
  });

  it('is one app-level editor that asks the server who may write and saves through the one writer', () => {
    expect(APP).toContain('<ClubMessageEditorHost />');
    expect(HOST).toContain("supabase.rpc('fn_get_club_entry_message'");
    expect(HOST).toContain('result.ok && result.can_manage');
    expect(HOST).toContain("supabase.rpc('fn_set_club_lobby_message'");
    expect(HOST).toContain('maxLength={CLUB_ENTRY_MESSAGE_MAX}');
    expect(HOST).toContain('recordSaved(clubId');
  });
});

describe('texting a number in the Club Message', () => {
  it.each([false, true])('opens SMS independently of staff editing (staff %s)', (canEdit) => {
    render(
      <LobbyClubMessageRow clubId="kings" message="Text me at 708-555-0172." canEdit={canEdit} />
    );
    const link = screen.getByRole('link', { name: 'Text 708-555-0172' });
    expect(link.getAttribute('href')).toBe('sms:+17085550172');
    expect(link.closest('button')).toBeNull();
    link.addEventListener('click', (event) => event.preventDefault());
    fireEvent.click(link);
    expect(useClubMessageStore.getState().editor).toBeNull();
    if (canEdit) {
      fireEvent.click(screen.getByRole('button', { name: 'Edit Club Message' }));
      expect(useClubMessageStore.getState().editor?.clubId).toBe('kings');
    } else expect(screen.queryByRole('button')).toBeNull();
  });

  it('updates destinations after edits, preserving formatting and punctuation', () => {
    const { rerender } = render(<LobbyClubMessageRow clubId="c" message="Text (312) 555-0123" />);
    expect(screen.getByRole('link').getAttribute('href')).toBe('sms:+13125550123');
    useClubMessageStore.getState().recordSaved('c', 'Text +1 773.555.0100 or 3125550199!');
    rerender(<LobbyClubMessageRow clubId="c" message="Old" />);
    expect(screen.getAllByRole('link').map((a) => a.getAttribute('href'))).toEqual([
      'sms:+17735550100',
      'sms:+13125550199',
    ]);
    expect(screen.getByRole('note').textContent).toContain('3125550199!');
  });

  it('leaves amounts, IDs, URLs and partial numbers alone', () => {
    render(
      <LobbyClubMessageRow
        clubId="c"
        message="12345 123456789012 A3125550100 https://site.test/3125550100 4,769.44"
      />
    );
    expect(screen.queryByRole('link')).toBeNull();
  });
});

it('reserves a full touch target for each SMS link above the staff edit surface', () => {
  const css = readFileSync(resolve('src/components/lobby/LobbyClubMessageRow.css'), 'utf8');
  expect(css).toMatch(
    /@media \(any-pointer: coarse\)\s*{\s*\.lobby-club-message__sms\s*{[^}]*min-height:\s*44px;/
  );
  render(
    <LobbyClubMessageRow clubId="kings" message="Text 708-886-3172 or 312-555-0123" canEdit />
  );
  expect(screen.getAllByRole('link').map((a) => a.getAttribute('href'))).toEqual([
    'sms:+17088863172',
    'sms:+13125550123',
  ]);
});

it('opens only the downline editor for an agent and never carries their number into another account', () => {
  const downline = { viewer: 'agent', can_edit: true, message: 'Text 312-555-0100' };
  const { rerender } = render(
    <LobbyClubMessageRow clubId="club" userId="agent" message="Default" downline={downline} />
  );
  expect(screen.getByRole('link').getAttribute('href')).toBe('sms:+13125550100');
  fireEvent.click(screen.getByRole('button', { name: 'Edit Club Message' }));
  expect(useClubMessageStore.getState().editor?.downlineViewer).toBe('agent');
  rerender(
    <LobbyClubMessageRow clubId="club" userId="other" message="Default" downline={downline} />
  );
  expect(screen.getByText('Default')).toBeTruthy();
  expect(screen.queryByRole('link')).toBeNull();
  expect(screen.queryByRole('button')).toBeNull();
});

it('automatically offers new agents the default until an override exists and keeps players read only', () => {
  const { rerender } = render(
    <LobbyClubMessageRow
      clubId="club"
      userId="new"
      message="Default"
      downline={{ viewer: 'new', can_edit: true, message: null }}
    />
  );
  expect(screen.getByText('Default')).toBeTruthy();
  expect(screen.getByRole('button')).toBeTruthy();
  rerender(
    <LobbyClubMessageRow
      clubId="club"
      userId="player"
      message="Default"
      downline={{ viewer: 'player', can_edit: false, message: 'My Agent' }}
    />
  );
  expect(screen.getByText('My Agent')).toBeTruthy();
  expect(screen.queryByRole('button')).toBeNull();
});
