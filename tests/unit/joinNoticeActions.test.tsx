/**
 * A JOIN NOTICE IS ANSWERED FROM THE NOTICE (Dan, 2026-12-11).
 *
 * Approve / Deny show only while the feed says the request is pending and the
 * viewer can review; both ask first and post to the World Hub route that runs
 * fn_review_join_request under the viewer's own session. A late or second
 * answer shows the state the server reports. A joined member offers View
 * Player and Send Welcome Message, which only opens a Messenger draft.
 */
import React from 'react';
import { readFileSync } from 'node:fs';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  confirm: vi.fn(),
  leave: vi.fn(),
  navigate: vi.fn(),
  toast: { success: vi.fn(), info: vi.fn(), error: vi.fn() },
}));
vi.mock('../../src/components/common/confirmDialog', () => ({ confirmDialog: h.confirm }));
vi.mock('../../src/lib/openExternal', () => ({ leaveForHub: h.leave }));
vi.mock('../../src/components/common/Toast', () => ({ useToast: () => h.toast }));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    auth: { getSession: async () => ({ data: { session: { access_token: 'operator-jwt' } } }) },
  },
}));
vi.mock('react-router-dom', async (orig) => ({
  ...(await orig<typeof import('react-router-dom')>()),
  useNavigate: () => h.navigate,
}));

import JoinNoticeActions from '../../src/components/notifications/JoinNoticeActions';
import { joinStatusLabel, readJoinNotice } from '../../src/components/notifications/joinNotice';

const CLUB = 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4';
const PLAYER = '3c13fd58-f130-4ebe-9c70-880da3541835';
const base = {
  clubId: CLUB,
  playerId: PLAYER,
  requested: true,
  clubName: 'KINGS CLUB',
  state: 'pending',
  canReview: true,
  welcomeLink: `/hub/messenger?recipientId=${PLAYER}&suggest=Welcome`,
};

function mount(raw: Record<string, unknown>, onState = vi.fn()) {
  const notice = readJoinNotice(raw)!;
  render(
    <MemoryRouter>
      <div className="arena-workspace">
        <JoinNoticeActions notice={notice} playerName="elzevach" onState={onState} />
      </div>
    </MemoryRouter>
  );
  return onState;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  for (const fn of [h.confirm, h.leave, h.navigate, h.toast.success, h.toast.info, h.toast.error])
    fn.mockReset();
});

describe('join notice actions', () => {
  it('reads only the shape the feed writes', () => {
    expect(readJoinNotice(base)?.state).toBe('pending');
    expect(readJoinNotice({ ...base, clubId: 'x' })).toBeNull();
    expect(readJoinNotice({ ...base, state: 'weird' })).toBeNull();
    expect(readJoinNotice({ ...base, welcomeLink: 'https://evil.example' })?.welcomeLink).toBe(
      `/hub/messenger?recipientId=${PLAYER}`
    );
  });

  it('labels every state without an em dash', () => {
    const labels = [
      joinStatusLabel(readJoinNotice(base)!),
      joinStatusLabel(readJoinNotice({ ...base, canReview: false })!),
      joinStatusLabel(readJoinNotice({ ...base, state: 'active' })!),
      joinStatusLabel(readJoinNotice({ ...base, state: 'none' })!),
      joinStatusLabel(readJoinNotice({ ...base, state: 'unknown' })!),
    ].map((l) => l?.text);
    expect(labels).toEqual([
      'Waiting For Your Review',
      'Waiting For A Club Admin',
      'Approved',
      'Request Closed',
      'Status Unavailable',
    ]);
    for (const l of labels) expect(l).not.toContain('—');
  });

  it('approves after asking, under the viewer token, and shows the new state', async () => {
    h.confirm.mockResolvedValue(true);
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({ success: true, outcome: 'approved', state: 'active' }),
    }));
    vi.stubGlobal('fetch', fetchMock);
    const onState = mount(base);
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(onState).toHaveBeenCalledWith('active'));
    expect(h.confirm).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'Admit Elzevach To KINGS CLUB?' })
    );
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/club-arena/join-request-decision');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer operator-jwt');
    expect(JSON.parse(String(init.body))).toEqual({
      clubId: CLUB,
      playerId: PLAYER,
      decision: 'approve',
    });
    expect(h.toast.success).toHaveBeenCalledWith('Player Approved');
  });

  it('a declined confirmation sends nothing, and a late answer reports the current state', async () => {
    h.confirm.mockResolvedValueOnce(false);
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({ success: true, outcome: 'already_approved', state: 'active' }),
    }));
    vi.stubGlobal('fetch', fetchMock);
    const onState = mount(base);
    fireEvent.click(screen.getByRole('button', { name: 'Deny' }));
    await waitFor(() => expect(h.confirm).toHaveBeenCalledTimes(1));
    expect(fetchMock).not.toHaveBeenCalled();
    h.confirm.mockResolvedValueOnce(true);
    fireEvent.click(screen.getByRole('button', { name: 'Deny' }));
    await waitFor(() => expect(onState).toHaveBeenCalledWith('active'));
    expect(h.toast.info).toHaveBeenCalledWith('Already Approved');
  });

  it('no review keys for a viewer who cannot review or a request already answered', () => {
    mount({ ...base, canReview: false });
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(screen.getByRole('button', { name: 'View Player' })).toBeTruthy();
    cleanup();
    mount({ ...base, state: 'none' });
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(screen.getByRole('status').textContent).toBe('Request Closed');
  });

  it('a joined member offers View Player and a welcome draft, never a send', () => {
    mount({ ...base, requested: false, state: 'active' });
    fireEvent.click(screen.getByRole('button', { name: 'View Player' }));
    expect(h.navigate).toHaveBeenCalledWith(`/clubs/${CLUB}/members/${PLAYER}`);
    fireEvent.click(screen.getByRole('button', { name: 'Send Welcome Message' }));
    expect(h.leave).toHaveBeenCalledWith(base.welcomeLink);
    const src = readFileSync('src/components/notifications/JoinNoticeActions.tsx', 'utf8');
    expect(src).not.toMatch(/send-message|fn_send_message/);
  });

  it('the stylesheet is scoped to the arena workspace and draws no hover', () => {
    const css = readFileSync('src/components/notifications/JoinNoticeActions.css', 'utf8').replace(
      /\/\*[\s\S]*?\*\//g,
      ''
    );
    const sels = [...css.matchAll(/([^{}]+)\{/g)]
      .map((m) => m[1].trim())
      .filter((s) => s && !s.startsWith('@'));
    expect(sels.length).toBeGreaterThan(4);
    for (const s of sels) expect(s.startsWith('.arena-workspace ')).toBe(true);
    expect(css).not.toContain(':hover');
  });

  it('the Applicants page consumes a push action once and asks before deciding', () => {
    const page = readFileSync('src/pages/ClubApplicantsPage.tsx', 'utf8');
    expect(page).toContain("params.get('review')");
    expect(page).toContain("next.delete('decision');");
    expect(page).toContain("void review(applicant, decision === 'approve');");
    expect(page).toContain("toast.info('This Request Is No Longer Pending');");
  });
});
