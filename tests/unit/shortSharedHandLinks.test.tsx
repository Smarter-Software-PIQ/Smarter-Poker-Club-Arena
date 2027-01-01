/**
 * SHORT SHARED-HAND LINKS (2026-11-06): smarter.poker/.../h/<token> maps to the
 * same payload as /replay?h= (migration 20261107021555; native proof
 * scripts/dev/test-shared-hands-postgres.sh). Pinned here:
 *  - the service: tokens, the preview carries public facts only, and open()
 *    keeps "unreachable" apart from "missing";
 *  - the /h/:token page renders the same replay, or says revoked / missing /
 *    could not load;
 *  - Link sends the short link once reserved, marks it sent, and the sender can
 *    see views and Stop Sharing; the long link stands in until then;
 *  - the Share sheet sends the short link and records the send;
 *  - the route is registered and shares the replay's quiet chrome.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

const rpc = vi.hoisted(() => vi.fn());
const signedIn = vi.hoisted(() => vi.fn(() => false));
vi.mock('@/lib/supabase', () => {
  const chain = () => {
    const q: Record<string, unknown> = {};
    for (const k of ['select', 'eq', 'in', 'order', 'limit']) q[k] = vi.fn(() => q);
    q.maybeSingle = vi.fn(async () => ({ data: null, error: null }));
    return q;
  };
  return { supabase: { rpc, from: vi.fn(() => chain()) } };
});
vi.mock('@/services/SoundService', () => ({
  soundService: new Proxy({}, { get: () => vi.fn() }),
  haptic: new Proxy({}, { get: () => vi.fn() }),
}));
vi.mock('@/hooks/useAuthUser', () => ({ useAuthUser: () => ({ user: null }) }));
vi.mock('@/lib/authUtils', async (orig) => ({
  ...(await orig<typeof import('@/lib/authUtils')>()),
  hasLocalSession: signedIn,
}));

import {
  normalizeSharedHandToken,
  openSharedHand,
  previewFromShareable,
  shortHandUrl,
} from '@/services/SharedHandLinkService';
import { encodeHand, ShareHand, type ShareableHand } from '@/components/table/ShareHand';
import { shareableFromModel } from '@/lib/shareHandModel';
import { buildReplay, replayInputFromRow } from '@/utils/handReplay';
import { HandDetailModal } from '@/components/table/HandDetailModal';
import { adaptServiceHandToPanel } from '@/lib/handHistoryAdapter';

const src = (p: string) => readFileSync(resolve(__dirname, '../..', p), 'utf8');
const SENDER = 'sender-uuid';
const ROW = {
  id: 'hand-uuid',
  hand_number: 56019216,
  game_variant: 'nlh',
  small_blind: 0.25,
  big_blind: 0.5,
  pot_size: 3.43,
  button_seat: 2,
  started_at: '2026-11-06T19:56:52.000Z',
  community_cards: ['9hearts', 'Jhearts', '3clubs', 'Ahearts', '6spades'],
  players: [
    { userId: SENDER, username: 'Mongo', seat: 1, stack: 160, cards: [] },
    { userId: 'v', username: 'Vegas_Owen', seat: 2, stack: 54, cards: [] },
  ],
  actions: [
    { seat: 1, userId: SENDER, action: 'sb', amount: 0.25, stage: 'preflop' },
    { seat: 2, userId: 'v', action: 'bb', amount: 0.5, stage: 'preflop' },
    { seat: 1, userId: SENDER, action: 'call', amount: 0.25, stage: 'preflop' },
    { seat: 2, userId: 'v', action: 'check', amount: 0, stage: 'preflop' },
  ],
  winners: [{ userId: 'v', amount: 1, potIndex: 0 }],
  hole_cards: null,
  showdown: null,
};
const hand = (): ShareableHand =>
  shareableFromModel(
    buildReplay(
      replayInputFromRow(ROW as never, {
        privateHoleCards: {
          [SENDER]: [
            { rank: 'K', suit: 'hearts' },
            { rank: '4', suit: 'clubs' },
          ] as never,
        },
      })
    ),
    { id: ROW.id, tableName: 'NLH 0.25/0.50', heroUserId: SENDER }
  );

const post = vi.hoisted(() => vi.fn());
beforeEach(() => {
  rpc.mockReset();
  signedIn.mockReset();
  signedIn.mockReturnValue(false);
  post.mockReset();
  post.mockResolvedValue({ ok: true, json: async () => ({ counted: true }) });
  vi.stubGlobal('fetch', post);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('the service', () => {
  it('accepts only the 8-character token alphabet', () => {
    expect(normalizeSharedHandToken('AbCd2345')).toBe('AbCd2345');
    expect(normalizeSharedHandToken('AbCd234l')).toBeNull(); // l is excluded
    expect(normalizeSharedHandToken('../etc')).toBeNull();
    // The World Hub preview page, which sends a person on to /hub/club-arena/h/.
    expect(shortHandUrl('AbCd2345', 'https://smarter.poker')).toBe(
      'https://smarter.poker/h/AbCd2345'
    );
  });

  it('a preview carries the board, pot, stakes and sender, never hole cards', () => {
    const p = previewFromShareable(hand());
    expect(p).toMatchObject({
      handNumber: '56019216',
      tableName: 'NLH 0.25/0.50',
      senderName: 'Mongo',
    });
    expect(p.board).toBe('9h Jh 3c Ah 6s');
    expect(JSON.stringify(p)).not.toMatch(/Kh|4c/);
  });

  it('open keeps an unreachable server apart from a missing link', async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'fetch failed' } });
    expect(await openSharedHand('AbCd2345')).toEqual({ status: 'unreachable' });
    rpc.mockResolvedValueOnce({ data: { found: false }, error: null });
    expect(await openSharedHand('AbCd2345')).toEqual({ status: 'missing' });
    rpc.mockResolvedValueOnce({ data: { found: true, revoked: true }, error: null });
    expect(await openSharedHand('AbCd2345')).toEqual({ status: 'revoked' });
    rpc.mockResolvedValueOnce({
      data: { found: true, revoked: false, payload: 'v4~x', invite: 'hstaaaa' },
      error: null,
    });
    expect(await openSharedHand('AbCd2345')).toEqual({
      status: 'open',
      payload: 'v4~x',
      invite: 'HSTAAAA',
    });
    rpc.mockClear();
    expect(await openSharedHand('nope')).toEqual({ status: 'missing' });
    expect(rpc).not.toHaveBeenCalled();
  });

  // Migration 20261126054024 (issue #9828): the anon door only reads, and a
  // view is counted through its own signed-in door.
  it('opening only reads: a signed-out visitor never reaches the view counter', async () => {
    rpc.mockResolvedValue({
      data: { found: true, revoked: false, payload: 'v4~x', invite: null },
      error: null,
    });
    expect((await openSharedHand('AbCd2345')).status).toBe('open');
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith('fn_ca_shared_hand_open', { p_token: 'AbCd2345' });
  });

  // A signed-out open is counted by World Hub's server route with the service
  // role (POST /api/club-arena/shared-hand-view), never through the RPC.
  it('a signed-out open posts the token to World Hub once, and never calls the counter RPC', async () => {
    rpc.mockResolvedValue({
      data: { found: true, revoked: false, payload: 'v4~x', invite: null },
      error: null,
    });
    expect((await openSharedHand('AbCd2345')).status).toBe('open');
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    const [url, init] = post.mock.calls[0];
    expect(new URL(String(url)).pathname).toBe('/api/club-arena/shared-hand-view');
    expect(init).toMatchObject({ method: 'POST', credentials: 'omit', keepalive: true });
    expect(JSON.parse(init.body)).toEqual({ token: 'AbCd2345' });
    expect(Object.keys(init.headers).map((h: string) => h.toLowerCase())).not.toContain(
      'authorization'
    );
    expect(rpc.mock.calls.map(([fn]) => fn)).toEqual(['fn_ca_shared_hand_open']);
  });

  it('a signed-out count that fails or hangs never fails or holds the open', async () => {
    rpc.mockResolvedValue({
      data: { found: true, revoked: false, payload: 'v4~x', invite: null },
      error: null,
    });
    post.mockRejectedValueOnce(new Error('offline'));
    expect((await openSharedHand('AbCd2345')).status).toBe('open');
    post.mockReturnValueOnce(new Promise(() => {}));
    expect((await openSharedHand('AbCd2345')).status).toBe('open');
    signedIn.mockImplementationOnce(() => {
      throw new Error('storage blocked');
    });
    expect((await openSharedHand('AbCd2345')).status).toBe('open');
  });

  it('a revoked, missing or unreachable link posts nothing', async () => {
    rpc.mockResolvedValueOnce({ data: { found: true, revoked: true }, error: null });
    expect(await openSharedHand('AbCd2345')).toEqual({ status: 'revoked' });
    rpc.mockResolvedValueOnce({ data: { found: false }, error: null });
    expect(await openSharedHand('AbCd2345')).toEqual({ status: 'missing' });
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'down' } });
    expect(await openSharedHand('AbCd2345')).toEqual({ status: 'unreachable' });
    expect(await openSharedHand('bad')).toEqual({ status: 'missing' });
    expect(post).not.toHaveBeenCalled();
  });

  it('a signed-in opener counts one view after the hand opens', async () => {
    signedIn.mockReturnValue(true);
    rpc.mockImplementation(async (fn: string) =>
      fn === 'fn_ca_shared_hand_open'
        ? { data: { found: true, revoked: false, payload: 'v4~x', invite: null }, error: null }
        : { data: { counted: true }, error: null }
    );
    expect((await openSharedHand('AbCd2345')).status).toBe('open');
    await waitFor(() =>
      expect(rpc).toHaveBeenCalledWith('fn_ca_shared_hand_count_view', { p_token: 'AbCd2345' })
    );
    // Counted once: the signed-in open never also posts to World Hub.
    expect(rpc.mock.calls.filter(([fn]) => fn === 'fn_ca_shared_hand_count_view')).toHaveLength(1);
    expect(post).not.toHaveBeenCalled();
  });

  it('a revoked, missing or unreachable link counts nothing, and a failed count never fails the open', async () => {
    signedIn.mockReturnValue(true);
    rpc.mockResolvedValueOnce({ data: { found: true, revoked: true }, error: null });
    expect(await openSharedHand('AbCd2345')).toEqual({ status: 'revoked' });
    rpc.mockResolvedValueOnce({ data: { found: false }, error: null });
    expect(await openSharedHand('AbCd2345')).toEqual({ status: 'missing' });
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'down' } });
    expect(await openSharedHand('AbCd2345')).toEqual({ status: 'unreachable' });
    expect(rpc.mock.calls.map(([fn]) => fn)).not.toContain('fn_ca_shared_hand_count_view');

    rpc.mockImplementation(async (fn: string) => {
      if (fn === 'fn_ca_shared_hand_count_view') throw new Error('offline');
      return { data: { found: true, revoked: false, payload: 'v4~x', invite: null }, error: null };
    });
    expect((await openSharedHand('AbCd2345')).status).toBe('open');
  });
});

describe('the /h/:token page', () => {
  const open = async () => {
    const { default: Page } = await import('@/pages/share/ShortHandReplayPage');
    render(
      <MemoryRouter initialEntries={['/h/AbCd2345']}>
        <Routes>
          <Route path="/h/:token" element={<Page />} />
        </Routes>
      </MemoryRouter>
    );
  };

  it('renders the same replay, with the sender’s invite door', async () => {
    rpc.mockResolvedValue({
      data: { found: true, revoked: false, payload: encodeHand(hand()), invite: 'HSTAAAA' },
      error: null,
    });
    await open();
    await screen.findByText('Hand #56019216');
    expect(rpc).toHaveBeenCalledWith('fn_ca_shared_hand_open', { p_token: 'AbCd2345' });
    expect(screen.getByRole('link', { name: 'Create Account' }).getAttribute('href')).toBe(
      '/i/HSTAAAA'
    );
  });

  it.each([
    [{ data: { found: true, revoked: true }, error: null }, 'This Hand Is No Longer Shared'],
    [{ data: { found: false }, error: null }, 'This Hand Link Does Not Exist'],
    [{ data: null, error: { message: 'down' } }, 'Could Not Load This Hand'],
  ])('says so plainly (%#)', async (answer, title) => {
    rpc.mockResolvedValue(answer);
    await open();
    await screen.findByText(title);
  });
});

describe('the Share sheet', () => {
  it('sends the short link once reserved and records the send', async () => {
    const onShared = vi.fn();
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    render(
      <ShareHand
        isOpen
        onClose={() => {}}
        hand={hand()}
        shortUrl="https://smarter.poker/hub/club-arena/h/AbCd2345"
        onShared={onShared}
      />
    );
    expect(
      (
        screen.getByDisplayValue(
          'https://smarter.poker/hub/club-arena/h/AbCd2345'
        ) as HTMLInputElement
      ).value
    ).toBeTruthy();
    const copyButton = screen.getByRole('button', { name: 'Copy Link' });
    expect(copyButton.textContent).toBe('Copy');
    fireEvent.click(copyButton);
    await waitFor(() => expect(onShared).toHaveBeenCalledTimes(1));
    expect(writeText).toHaveBeenCalledWith('https://smarter.poker/hub/club-arena/h/AbCd2345');
    expect(screen.getByRole('button', { name: 'Link Copied' }).textContent).toBe('Copied');
  });

  it('a copy that did not happen is said on screen, with the link selected (2026-11-15)', async () => {
    const onShared = vi.fn();
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn(() => Promise.reject(new DOMException('x', 'NotAllowedError'))) },
      configurable: true,
    });
    (document as unknown as { execCommand: unknown }).execCommand = vi.fn(() => false);
    render(
      <ShareHand
        isOpen
        onClose={() => {}}
        hand={hand()}
        shortUrl="https://smarter.poker/hub/club-arena/h/AbCd2345"
        onShared={onShared}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Copy Link' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Copy Is Blocked Here. The Link Is Selected, Copy It By Hand.'
    );
    const input = screen.getByRole('textbox', { name: 'Hand Link' }) as HTMLInputElement;
    expect(document.activeElement).toBe(input);
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe(input.value.length);
    expect(onShared).not.toHaveBeenCalled();
  });

  it('replaces a recent Copied result with the failed retry and keeps the alert until success', async () => {
    const onShared = vi.fn();
    const writeText = vi
      .fn<() => Promise<void>>()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new DOMException('blocked', 'NotAllowedError'))
      .mockResolvedValueOnce(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    (document as unknown as { execCommand: unknown }).execCommand = vi.fn(() => false);
    render(
      <ShareHand
        isOpen
        onClose={() => {}}
        hand={hand()}
        shortUrl="https://smarter.poker/h/AbCd2345"
        onShared={onShared}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Copy Link' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Link Copied' }));
    expect(await screen.findByRole('alert')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Link Copied' })).toBeNull();
    expect(onShared).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Copy Link' }));
    expect(await screen.findByRole('button', { name: 'Link Copied' })).toBeVisible();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(onShared).toHaveBeenCalledTimes(2);
  });

  it('does not let a slower earlier copy overwrite the latest failed attempt', async () => {
    const onShared = vi.fn();
    let finishFirst!: () => void;
    const first = new Promise<void>((resolve) => {
      finishFirst = resolve;
    });
    const writeText = vi
      .fn<() => Promise<void>>()
      .mockReturnValueOnce(first)
      .mockRejectedValueOnce(new DOMException('blocked', 'NotAllowedError'));
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    (document as unknown as { execCommand: unknown }).execCommand = vi.fn(() => false);
    render(
      <ShareHand
        isOpen
        onClose={() => {}}
        hand={hand()}
        shortUrl="https://smarter.poker/h/AbCd2345"
        onShared={onShared}
      />
    );
    const copy = screen.getByRole('button', { name: 'Copy Link' });
    fireEvent.click(copy);
    fireEvent.click(copy);
    expect(await screen.findByRole('alert')).toBeVisible();
    finishFirst();
    await waitFor(() => expect(onShared).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('alert')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Link Copied' })).toBeNull();
  });

  it('a short link embeds with ?embed=true, a long one with &embed=true', () => {
    const share = src('src/components/table/ShareHand.tsx');
    expect(share).toContain("const sep = shareUrl.includes('?') ? '&' : '?';");
  });
});

describe('Link and the sender’s controls, on the real popup', () => {
  const HERO = 'hero-1';
  const record = () =>
    adaptServiceHandToPanel(
      {
        id: 'h-1',
        serial_number: '7',
        table_id: 't-1',
        table_name: 'Midway 1/2',
        played_at: '2026-09-05T01:00:00.000Z',
        hand_number: 7,
        total_hands: 0,
        main_pot: 3,
        side_pots: [],
        community_cards: [],
        players: [
          {
            seat: 1,
            user_id: HERO,
            username: 'Hero',
            avatar_url: null,
            position: 'SB',
            hole_cards: [],
            result: 2,
            is_winner: true,
          },
          {
            seat: 2,
            user_id: 'v',
            username: 'Villain',
            avatar_url: null,
            position: 'BB',
            hole_cards: [],
            result: -2,
            is_winner: false,
          },
        ],
        actions: [{ player_id: 'v', action: 'fold', amount: 0, street: 'preflop', timestamp: 1 }],
        winners: [{ user_id: HERO, amount: 3, pot_index: 0 }],
        winners_by_board: [],
        rake: 0,
        bbj_fee: 0,
        game_type: 'NLH',
        stakes: '1/2',
      } as never,
      HERO
    );

  it('sends the reserved short link, marks it sent, shows views and stops sharing', async () => {
    rpc.mockImplementation(async (fn: string) => {
      if (fn === 'fn_ca_shared_hand_reserve')
        return { data: { success: true, token: 'AbCd2345', sent: false, views: 0 }, error: null };
      if (fn === 'fn_ca_shared_hand_revoke') return { data: { success: true }, error: null };
      return { data: { success: true }, error: null };
    });
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    render(<HandDetailModal isOpen onClose={() => {}} hands={[record()]} heroId={HERO} />);
    await waitFor(() =>
      expect(rpc).toHaveBeenCalledWith(
        'fn_ca_shared_hand_reserve',
        expect.objectContaining({ p_payload: expect.any(String) })
      )
    );
    const reserve = rpc.mock.calls.find(([fn]) => fn === 'fn_ca_shared_hand_reserve')![1] as {
      p_preview: Record<string, string>;
    };
    expect(reserve.p_preview).toMatchObject({ handNumber: '7', senderName: 'Hero' });
    await new Promise((r) => setTimeout(r, 0));
    fireEvent.click(screen.getByLabelText('Copy Link To This Hand'));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect((writeText.mock.calls[0] as unknown as [string])[0]).toMatch(/\/h\/AbCd2345$/);
    expect(rpc).toHaveBeenCalledWith('fn_ca_shared_hand_mark_sent', { p_token: 'AbCd2345' });
    await screen.findByText(/Shared . 0 Views/);
    fireEvent.click(screen.getByRole('button', { name: 'Stop Sharing' }));
    await screen.findByText('Sharing Stopped. The Old Link No Longer Opens This Hand.');
    expect(rpc).toHaveBeenCalledWith('fn_ca_shared_hand_revoke', { p_token: 'AbCd2345' });
  });

  it('without a reservation, Link sends the long link that always works', async () => {
    rpc.mockResolvedValue({ data: null, error: { message: 'down' } });
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    render(<HandDetailModal isOpen onClose={() => {}} hands={[record()]} heroId={HERO} />);
    fireEvent.click(screen.getByLabelText('Copy Link To This Hand'));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect((writeText.mock.calls[0] as unknown as [string])[0]).toContain(
      '/hub/club-arena/replay?h='
    );
    expect(screen.queryByText('Stop Sharing')).toBeNull();
  });

  it('Link tapped before the reservation answers sends the short link, not the long one', async () => {
    let answer: (v: unknown) => void = () => {};
    rpc.mockImplementation((fn: string) => {
      if (fn === 'fn_ca_shared_hand_reserve')
        return new Promise((resolve) => {
          answer = resolve;
        });
      return Promise.resolve({ data: { success: true }, error: null });
    });
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    render(<HandDetailModal isOpen onClose={() => {}} hands={[record()]} heroId={HERO} />);
    await waitFor(() =>
      expect(rpc).toHaveBeenCalledWith('fn_ca_shared_hand_reserve', expect.anything())
    );
    fireEvent.click(screen.getByLabelText('Copy Link To This Hand'));
    await new Promise((r) => setTimeout(r, 20));
    // Still being made: nothing has been sent, least of all the long link.
    expect(writeText).not.toHaveBeenCalled();
    answer({ data: { success: true, token: 'AbCd2345', sent: false, views: 0 }, error: null });
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect((writeText.mock.calls[0] as unknown as [string])[0]).toMatch(/\/h\/AbCd2345$/);
    await waitFor(() =>
      expect(rpc).toHaveBeenCalledWith('fn_ca_shared_hand_mark_sent', { p_token: 'AbCd2345' })
    );
  });
});

describe('a share never sends the long link while the short one is on its way (Dan 2026-11-18)', () => {
  it('the sheet waits: no long link on screen, nothing to copy, until the short link lands', async () => {
    const onShared = vi.fn();
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const view = render(
      <ShareHand isOpen onClose={() => {}} hand={hand()} shortPending onShared={onShared} />
    );
    const box = screen.getByLabelText('Hand Link') as HTMLInputElement;
    expect(box.value).toBe('Creating Your Short Link');
    expect(box.value).not.toContain('replay?h=');
    expect(box.getAttribute('data-link-state')).toBe('pending');
    const copy = screen.getByRole('button', { name: 'Copy Link' }) as HTMLButtonElement;
    expect(copy.disabled).toBe(true);
    fireEvent.click(copy);
    await new Promise((r) => setTimeout(r, 0));
    expect(writeText).not.toHaveBeenCalled();
    expect(onShared).not.toHaveBeenCalled();

    view.rerender(
      <ShareHand
        isOpen
        onClose={() => {}}
        hand={hand()}
        shortUrl="https://smarter.poker/h/AbCd2345"
        onShared={onShared}
      />
    );
    const ready = screen.getByLabelText('Hand Link') as HTMLInputElement;
    expect(ready.value).toBe('https://smarter.poker/h/AbCd2345');
    expect(ready.getAttribute('data-link-state')).toBe('short');
    fireEvent.click(screen.getByRole('button', { name: 'Copy Link' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('https://smarter.poker/h/AbCd2345'));
  });

  it('a reservation that really failed is the only time the long link is sent', () => {
    render(<ShareHand isOpen onClose={() => {}} hand={hand()} />);
    // Global popup chrome must not erase the deck scene on this panel.
    expect(screen.getByRole('dialog', { name: 'Share Hand' })).toHaveAttribute(
      'data-popup-chassis',
      'none'
    );
    const box = screen.getByLabelText('Hand Link') as HTMLInputElement;
    expect(box.value).toContain('/replay?h=');
    expect(box.getAttribute('data-link-state')).toBe('long');
  });
});

describe('Link and the sender’s controls', () => {
  it('Link prefers the reserved short link, marks it sent only once it went, and shows views with Stop Sharing', () => {
    const modal = src('src/components/table/HandDetailModal.tsx');
    expect(modal).toContain('if (h.id === hand?.id && shortLink.url) return shortLink.url;');
    expect(modal).toContain('if (sent && made) shortLink.markSent();');
    // Dan 2026-11-18: a short link still being made is waited for.
    expect(modal).toContain('shortLink.pending ? await shortLink.ready() : shortLink.url');
    expect(modal).toContain('Stop Sharing');
    expect(modal).toContain('Sharing Stopped. The Old Link No Longer Opens This Hand.');
    for (const caller of [
      'src/pages/HandHistoryPage.tsx',
      'src/components/table/TableModalsLayer.tsx',
    ]) {
      const s = src(caller);
      expect(s).toContain('shortUrl={shareShort.url}');
      expect(s).toContain('shortPending={shareShort.pending}');
      expect(s).toContain('onShared={shareShort.markSent}');
    }
  });
});

describe('the route', () => {
  it('is registered beside /replay and shares its quiet chrome', () => {
    expect(src('src/App.tsx')).toContain(
      '<Route path="/h/:token" element={<ShortHandReplayPage />} />'
    );
    expect(src('src/components/club/clubFooterVisibility.ts')).toContain('/^\\/h(?:\\/|$)/');
    expect(src('src/components/notifications/FirstRunPushPrompt.tsx')).toContain(
      "'/h', // a short shared-hand link"
    );
  });
});
