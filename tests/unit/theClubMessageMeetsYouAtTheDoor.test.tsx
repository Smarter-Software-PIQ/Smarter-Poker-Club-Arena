import { readFileSync } from 'node:fs';
import { render, screen } from '@testing-library/react';
import { act, StrictMode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  entry: null as any,
  posts: [] as Array<{ id: string; title: string; content: string }>,
  claimCalls: [] as any[],
  dismissCalls: [] as any[],
  saveCalls: [] as any[],
}));

vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    from: () => {
      const q: any = {
        select: () => q,
        eq: () => q,
        order: () => q,
        limit: async () => ({ data: mocks.posts, error: null }),
      };
      return q;
    },
    rpc: (name: string, args: any) => {
      if (name === 'fn_claim_club_entry_news') {
        mocks.claimCalls.push(args);
        const data = { ...mocks.entry, announcements: mocks.posts };
        return Promise.resolve({ data, error: null });
      }
      if (name === 'fn_dismiss_club_message') {
        mocks.dismissCalls.push(args);
        return Promise.resolve({ data: { ok: true, dismissed_revision: 7 }, error: null });
      }
      if (name === 'fn_set_club_lobby_message') {
        mocks.saveCalls.push(args);
        return Promise.resolve({
          data: { ok: true, lobby_message: args.p_message, revision: 8 },
          error: null,
        });
      }
      return Promise.resolve({ data: null, error: null });
    },
  },
}));
vi.mock('../../src/hooks/useAuthUser', () => ({
  useAuthUser: () => ({ user: { id: 'player-1' } }),
}));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: () => {} }));

import ClubEntryMessage, {
  CLUB_ENTRY_MESSAGE_MAX,
} from '../../src/components/club/ClubEntryMessage';

const read = (p: string) => readFileSync(p, 'utf8');

const SHOWING = {
  ok: true,
  message: 'Tonight At 8, Double Rakeback On Every Nine Handed Table',
  revision: 7,
  should_show: true,
};

const renderGreeting = (canEdit = false) =>
  render(
    <ClubEntryMessage
      clubId="club-1"
      clubName="Kings Club"
      canEdit={canEdit}
      onOpenAnnouncements={() => {}}
      onToast={() => {}}
    />
  );

const flush = async () => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
};

/**
 * Owner direction (Dan 2026-12-12):
 * "when new players join the kings club, or any other club, they get hit with
 * a 'club message' pop up. Do not display that pop up to anyone who joins any
 * club again."
 *
 * The Club Message lives inline in <LobbyClubMessageRow> under the Player
 * Wallet Balance (Dan 2026-12-06) and is edited by staff via
 * <ClubMessageEditorHost>. No player joining or entering any club may ever be
 * interrupted by the Club Message entry popup again.
 */
describe('the Club Message entry popup is permanently retired', () => {
  beforeEach(() => {
    localStorage.clear();
    mocks.posts = [];
    mocks.entry = SHOWING;
    mocks.claimCalls = [];
    mocks.dismissCalls = [];
    mocks.saveCalls = [];
  });

  it('never opens a Club Message popup on entry even when the server has an unseen message', async () => {
    renderGreeting(false);
    await flush();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText(SHOWING.message)).toBeNull();
    expect(mocks.claimCalls).toEqual([]);
    expect(mocks.dismissCalls).toEqual([]);
  });

  it('never opens a Club Message popup for unread club announcements', async () => {
    mocks.entry = { ok: true, should_show: false };
    mocks.posts = [{ id: 'post-1', title: 'club update', content: 'new games today' }];
    renderGreeting(false);
    await flush();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText('Club Update')).toBeNull();
    expect(screen.queryByText('New Games Today')).toBeNull();
    expect(mocks.claimCalls).toEqual([]);
  });

  it('never opens a Club Message popup for club staff or under StrictMode', async () => {
    render(
      <StrictMode>
        <ClubEntryMessage
          clubId="club-1"
          clubName="Kings Club"
          canEdit
          onOpenAnnouncements={() => {}}
          onToast={() => {}}
        />
      </StrictMode>
    );
    await flush();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(mocks.claimCalls).toEqual([]);
  });

  it('keeps the 240-character cap export while removing popup modal and claim RPC plumbing', () => {
    expect(CLUB_ENTRY_MESSAGE_MAX).toBe(240);
    const src = read('src/components/club/ClubEntryMessage.tsx');
    expect(src).not.toContain('fn_claim_club_entry_news');
    expect(src).not.toContain('fn_dismiss_club_message');
    expect(src).not.toContain('localStorage');
    expect(src).not.toContain('<Modal');
  });
});

describe('the club lobby never mounts the Club Message popup', () => {
  it('removes ClubEntryMessage from ClubHomePage while keeping LobbyClubMessageRow and retired-strip absences', () => {
    const page = read('src/pages/ClubHomePage.tsx');
    expect(page).not.toContain('<ClubEntryMessage');
    expect(page).not.toContain("from '../components/club/ClubEntryMessage'");
    expect(page).toContain('<LobbyClubMessageRow');
    expect(page).not.toContain('club-mobile-owner-message');
    expect(page).not.toContain('<ClubOwnerMessage');
    expect(page).not.toContain('lobby-top__notice-editor');
    expect(page).not.toContain('CLUB_LOBBY_MESSAGE_MAX_LENGTH');
  });

  it('does not claim entry popup receipts from ClubMessageEditorHost', () => {
    const host = read('src/components/club/ClubMessageEditorHost.tsx');
    expect(host).not.toContain('fn_claim_club_entry_news');
  });

  /** The staff Club Message editor modal still uses ClubEntryMessage.css with safe-area gutters. */
  it('leaves padding on every edge including the phone safe areas', () => {
    const css = read('src/components/club/ClubEntryMessage.css');
    expect(css).toContain('env(safe-area-inset-top)');
    expect(css).toContain('env(safe-area-inset-bottom)');
    expect(css).toContain('env(safe-area-inset-left)');
    expect(css).toContain('env(safe-area-inset-right)');
  });
});
