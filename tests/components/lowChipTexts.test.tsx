/**
 * Permission to text a player who is low on chips (Dan, 2026-12-25). The yes is
 * a legal record, so these hold what makes it one: never checked for the
 * player, never recorded without their own Save, the terms on screen first, and
 * the version sent the one that came with the words shown.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fx = vi.hoisted(() => ({
  user: { id: 'player-a' },
  token: 'session-token' as string | null,
  entry: null as unknown,
}));
vi.mock('../../src/hooks/useAuthUser', () => ({ useAuthUser: () => ({ user: fx.user }) }));
vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    auth: {
      getSession: async () => ({
        data: { session: fx.token ? { access_token: fx.token } : null },
        error: null,
      }),
    },
  },
}));
vi.mock('../../src/hooks/useDiamondGamesEntry', () => ({
  useDiamondGamesEntry: () => ({ entry: fx.entry }),
}));
vi.mock('../../src/hooks/useFirstDepositOffer', () => ({
  useFirstDepositOffer: (_c: string, _u: string, wanted: boolean) => ({
    settled: wanted,
    offer: null,
  }),
}));
vi.mock('react-router-dom', () => ({ useNavigate: () => vi.fn() }));

import DiamondBustPrompt from '../../src/components/games/DiamondBustPrompt';
import LowChipTextsChoice from '../../src/components/wallet/LowChipTextsChoice';
import { ASK_AGAIN_AFTER_MS } from '../../src/lib/lowChipTexts';

// Stand-in words: nothing in this repository may hold the real ones.
const wording = {
  version: 'served-v7',
  label: 'The Served Label',
  terms: 'The Served Terms. STOP. HELP.',
};
const off = { on: false, phoneVerified: true, phoneEnding: '0100', wording };
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const route = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
const posts = () => route.mock.calls.filter(([, init]) => init?.method === 'POST');
const box = () => screen.findByRole('checkbox', { name: wording.label });
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  // A fresh player each time: the popup also remembers within one visit.
  fx.user = { id: `player-${Math.random()}` };
  fx.token = 'session-token';
  route.mockReset();
  route.mockImplementation(async (_url, init) =>
    reply(init?.method === 'POST' ? { ...off, on: JSON.parse(String(init.body)).on } : off)
  );
  vi.stubGlobal('fetch', route);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('in the wallet', () => {
  it('is off until the player checks it and presses Save, and sends the version shown', async () => {
    render(<LowChipTextsChoice place="wallet" />);
    expect(await box()).not.toBeChecked();
    expect(route.mock.calls[0][0]).toBe('/api/notifications/low-chip-texts');
    expect(screen.getByRole('button', { name: 'Save My Choice' })).toBeDisabled();
    fireEvent.click(await box());
    await settle();
    expect(posts()).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Save My Choice' }));
    expect(await screen.findByText('Saved. Texts Are On.')).toBeInTheDocument();
    expect(posts()).toHaveLength(1);
    const init = posts()[0][1]!;
    expect(JSON.parse(String(init.body))).toEqual({ on: true, wordingVersion: 'served-v7' });
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer session-token');
  });

  it('shows the served words exactly, the number, and both links', async () => {
    render(<LowChipTextsChoice place="wallet" />);
    expect(await box()).toHaveAccessibleDescription(`${wording.terms} Terms And Privacy`);
    expect(screen.getByText('Texts Go To Your Verified Number Ending In 0100.')).toBeVisible();
    expect(screen.getByRole('link', { name: 'Terms' })).toHaveAttribute(
      'href',
      expect.stringMatching(/\/terms$/)
    );
    expect(screen.getByRole('link', { name: 'Privacy' })).toHaveAttribute(
      'href',
      expect.stringMatching(/\/privacy$/)
    );
  });

  it('turns off the same way it turns on', async () => {
    route.mockImplementationOnce(async () => reply({ ...off, on: true }));
    render(<LowChipTextsChoice place="wallet" />);
    expect(await box()).toBeChecked();
    fireEvent.click(await box());
    fireEvent.click(screen.getByRole('button', { name: 'Save My Choice' }));
    expect(await screen.findByText('Saved. Texts Are Off.')).toBeInTheDocument();
    expect(JSON.parse(String(posts()[0][1]!.body)).on).toBe(false);
  });

  it('offers verification, not a dead switch, without a verified number', async () => {
    route.mockImplementation(async () =>
      reply({ ...off, phoneVerified: false, phoneEnding: null })
    );
    render(<LowChipTextsChoice place="wallet" />);
    expect(await screen.findByRole('link', { name: 'Verify Your Phone Number' })).toHaveAttribute(
      'href',
      expect.stringContaining('/hub/verify-phone?next=%2F')
    );
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it.each([
    ['an error', async () => reply({ error: 'down' }, 503)],
    ['no network', async () => Promise.reject(new TypeError('offline'))],
    ['a page instead of an answer', async () => new Response('<html>')],
    ['an answer without the words', async () => reply({ ...off, wording: undefined })],
    [
      'an answer without the terms',
      async () => reply({ ...off, wording: { ...wording, terms: '' } }),
    ],
  ])('shows nothing on %s', async (_name, answer) => {
    route.mockImplementation(answer);
    const { container } = render(<LowChipTextsChoice place="wallet" />);
    await settle();
    expect(route).toHaveBeenCalled();
    expect(container).toBeEmptyDOMElement();
  });

  it('shows nothing and asks nothing when signed out', async () => {
    fx.token = null;
    const { container } = render(<LowChipTextsChoice place="wallet" />);
    await settle();
    expect(route).not.toHaveBeenCalled();
    expect(container).toBeEmptyDOMElement();
  });

  it('a save that never answers gives up, says so and can be tried again', async () => {
    render(<LowChipTextsChoice place="wallet" />);
    fireEvent.click(await box());
    vi.useFakeTimers();
    try {
      let signal: AbortSignal | null | undefined;
      route.mockImplementation((_url, init) => {
        signal = init?.signal;
        return new Promise<Response>(() => {});
      });
      fireEvent.click(screen.getByRole('button', { name: 'Save My Choice' }));
      expect(screen.getByRole('button', { name: 'Saving' })).toBeDisabled();
      await act(async () => void (await vi.advanceTimersByTimeAsync(12_000)));
      expect(signal?.aborted).toBe(true);
      expect(screen.getByRole('status')).toHaveTextContent('Could Not Reach Your Settings');
      expect(screen.getByRole('button', { name: 'Save My Choice' })).toBeEnabled();
      expect(screen.getByRole('checkbox')).toBeChecked();
    } finally {
      vi.useRealTimers();
    }
  });

  it('never says Saved when it was not, and gives the reason', async () => {
    render(<LowChipTextsChoice place="wallet" />);
    fireEvent.click(await box());
    route.mockImplementation(async () => reply({ error: 'These Terms Changed.' }, 409));
    fireEvent.click(screen.getByRole('button', { name: 'Save My Choice' }));
    expect(await screen.findByText('These Terms Changed.')).toBeInTheDocument();
    expect(screen.queryByText(/^Saved/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save My Choice' })).toBeEnabled();
  });
});

describe('in the out-of-chips popup', () => {
  const funded = { bust_prompt: false, member_chips: 100, diamonds: 25 };
  const empty = { bust_prompt: true, member_chips: 0, diamonds: 25 };
  function bust() {
    fx.entry = funded;
    const view = render(<DiamondBustPrompt clubId="club-a" />);
    fx.entry = empty;
    view.rerender(<DiamondBustPrompt clubId="club-a" />);
    return view;
  }
  const again = () => {
    sessionStorage.clear();
    route.mockClear();
    return bust();
  };

  it('opens with both keys working while the answer is still out', async () => {
    route.mockImplementation(() => new Promise(() => {}));
    bust();
    expect(screen.getByRole('dialog', { name: 'Diamond Spins' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Play Diamond Spins' })).toBeEnabled();
    // Its room is held, so nothing above it moves when the answer lands.
    expect(document.querySelector('.low-chip-texts--bust')).toBeEmptyDOMElement();
    fireEvent.click(screen.getByRole('button', { name: 'Not Now' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await settle();
    expect(posts()).toHaveLength(0);
  });

  it('comes after the two keys, unchecked, with the terms and its own Save once checked', async () => {
    bust();
    const tick = await box();
    expect(tick).not.toBeChecked();
    const key = screen.getByRole('button', { name: 'Play Diamond Spins' });
    expect(key.compareDocumentPosition(tick) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save My Choice' })).not.toBeInTheDocument();
    fireEvent.click(tick);
    expect(screen.getByText(wording.terms, { exact: false })).toBeVisible();
    await settle();
    expect(posts()).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Save My Choice' }));
    expect(await screen.findByText('Saved. Texts Are On.')).toBeInTheDocument();
    expect(posts()).toHaveLength(1);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it.each(['Not Now', 'Play Diamond Spins'])(
    'a checked box is not recorded by pressing %s',
    async (name) => {
      bust();
      fireEvent.click(await box());
      fireEvent.click(screen.getByRole('button', { name }));
      await settle();
      expect(posts()).toHaveLength(0);
    }
  );

  it('ignored once, it stays away for 30 days and then asks again', async () => {
    const first = bust();
    await box();
    first.unmount();

    const second = again();
    await settle();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(route).not.toHaveBeenCalled();
    expect(document.querySelector('.low-chip-texts')).toBeNull();
    second.unmount();

    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + ASK_AGAIN_AFTER_MS + 1000 });
    again();
    expect(await box()).not.toBeChecked();
  });

  it('is remembered for this visit when the device keeps nothing', async () => {
    const set = vi.fn(() => {
      throw new Error('Storage unavailable');
    });
    vi.stubGlobal('localStorage', { getItem: set, setItem: set, clear: () => {} });
    const first = bust();
    await box();
    first.unmount();
    again();
    await settle();
    expect(set).toHaveBeenCalled();
    expect(route).not.toHaveBeenCalled();
  });

  it('is not offered to a player who already said yes', async () => {
    route.mockImplementation(async () => reply({ ...off, on: true }));
    bust();
    await settle();
    expect(route).toHaveBeenCalled();
    expect(document.querySelector('.low-chip-texts')).toBeEmptyDOMElement();
  });
});

describe('one source for the words', () => {
  it('no source file here holds a copy of the label or the terms', () => {
    const copies = readdirSync('src', { recursive: true, encoding: 'utf8' })
      .filter((file) => /\.(tsx?|jsx?|mjs|json)$/.test(file))
      .filter((file) =>
        /Text Me When I Am Low|Automated Promotional Texts|low-chips-20\d\d/.test(
          readFileSync(`src/${file}`, 'utf8')
        )
      );
    expect(copies).toEqual([]);
  });

  it('the wallet page offers it', () => {
    expect(readFileSync('src/pages/PlayerWalletPage.tsx', 'utf8')).toContain(
      '<LowChipTextsChoice place="wallet" />'
    );
  });
});
