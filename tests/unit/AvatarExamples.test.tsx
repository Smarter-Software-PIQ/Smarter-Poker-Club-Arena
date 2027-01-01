import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const vip = vi.hoisted(() => ({ isMember: false, known: true }));
const library = vi.hoisted(() => ({ avatars: [] as object[] }));
const gate = vi.hoisted(() => ({ status: 'denied', hasAccess: false, isVip: false }));
// Creation is off for players (tests/custom-avatar-creation-is-off.law.test.tsx). The creator
// stays proven here with its switch on, so turning it back on is not a rebuild.
vi.mock('../../src/components/customization/customAvatarCreation', () => ({
  CUSTOM_AVATAR_CREATION_OPEN: true,
}));
vi.mock('../../src/hooks/useVIP', () => ({ useVIPStatus: () => vip }));
vi.mock('../../src/hooks/useVipIntroEligibility', async (load) => ({
  ...(await load<object>()),
  useVipIntroEligibility: () => ({
    eligible: null,
    reason: null,
    priceLine: null,
    reasonLine: null,
  }),
}));
vi.mock('../../src/lib/authToken', () => ({ getFreshAccessToken: async () => 'fixture' }));
vi.mock('../../src/lib/authUtils', async (load) => ({
  ...(await load<object>()),
  readLocalSession: () => ({ userId: 'player' }),
}));
vi.mock('../../src/lib/ownProfile', () => ({ invalidateOwnProfileCache: vi.fn() }));
vi.mock('../../src/lib/supabase', () => {
  const query: Record<string, unknown> = {};
  for (const name of ['select', 'eq', 'order']) query[name] = () => query;
  query.abortSignal = async () => ({ data: [], error: null });
  return { supabase: { from: () => query, storage: { from: () => ({}) } } };
});
vi.mock('../../src/components/common/Toast', () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn() }),
}));
vi.mock('../../src/services/SoundService', () => ({
  haptic: { light: vi.fn(), medium: vi.fn() },
}));
vi.mock('../../src/hooks/usePlayerPreference', () => ({
  usePlayerPreference: () => ['free', vi.fn()],
}));
vi.mock('../../src/services/AvatarService', () => ({
  normalizeAvatarUrl: (url: string) =>
    url.replace(/^\/avatars\/(vip|free)\/([^/.]+)\.webp$/, '/avatars/table/$1_$2@2x.webp'),
  avatarService: {
    getAvatarLibraryResult: async () => ({
      avatars: library.avatars,
      presetsFailed: false,
      customFailed: false,
    }),
    getCosmeticCatalog: async () => ({ ok: true, cosmetics: [] }),
    getCosmetics: async () => ({ ok: true, frame: null, aura: null }),
  },
}));
import { AvatarGallery } from '../../src/components/customization/AvatarGallery';

const close = vi.fn();
let place = '';
const Where = () => {
  place = useLocation().pathname + useLocation().search;
  return null;
};
const open = (props: object = {}) =>
  render(
    <MemoryRouter>
      <Where />
      <AvatarGallery isOpen userId="player" currentAvatarUrl="" onClose={close} {...props} />
    </MemoryRouter>
  );
const strip = () => screen.queryByText('Your Photo Or Idea, Your Avatar');
beforeEach(() => {
  Object.assign(vip, { isMember: false, known: true });
  close.mockClear();
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  vi.stubGlobal('fetch', async () => Response.json(gate));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('a player without VIP is shown what the avatar creator does', () => {
  it('shows examples only when the server has said "not VIP"', () => {
    open();
    expect(strip()).not.toBeNull();
    cleanup();
    for (const answer of [
      { isMember: true, known: true },
      { isMember: false, known: false },
    ]) {
      Object.assign(vip, answer);
      open();
      expect(strip()).toBeNull();
      cleanup();
    }
  });

  it('asks who the player is itself, so no screen can tell it a member is not one', () => {
    const files = (readdirSync('src', { recursive: true }) as string[])
      .filter((f) => f.endsWith('.tsx'))
      .map((f) => `src/${f}`)
      .filter((f) => /<AvatarGallery\b/.test(readFileSync(f, 'utf8')));
    expect(files.length).toBeGreaterThanOrEqual(6);
    for (const file of files) {
      const tag = /<AvatarGallery\b[\s\S]*?\n\s*\/>/.exec(readFileSync(file, 'utf8'))![0];
      expect(tag, file).not.toMatch(/\b(isVip|vipUnknown)=/);
    }
  });

  it('knows the portrait being worn by any of its spellings', async () => {
    library.avatars = [
      {
        id: 'free-wolf',
        name: 'Wolf',
        imageUrl: '/avatars/free/wolf.webp',
        thumbUrl: '/avatars/free/wolf.webp',
        category: 'free',
        isOwned: true,
      },
    ];
    open({ currentAvatarUrl: '/avatars/table/free_wolf@2x.webp' });
    const tile = await screen.findByRole('button', { name: 'Wolf' });
    expect(tile.getAttribute('aria-pressed')).toBe('true');
    library.avatars = [];
  });

  it('ships every example picture', () => {
    open();
    const pictures = [...strip()!.closest('button')!.querySelectorAll('img')];
    expect(pictures).toHaveLength(3);
    for (const img of pictures) {
      const name = new URL(img.src, 'https://smarter.poker').pathname.split('/').pop();
      expect(existsSync('public/images/avatar-examples/' + name)).toBe(true);
    }
  });

  it('opens the creator in the page and leads a refused player to VIP, never a dead end', async () => {
    open();
    fireEvent.click(strip()!);
    const go = await screen.findByText('Go VIP');
    expect(screen.getByText('See What You Can Create')).toBeTruthy();
    fireEvent.click(go);
    // The dialog closes, so it cannot cover the VIP page.
    await waitFor(() => expect(close).toHaveBeenCalledTimes(1));
    expect(place).toBe('/marketplace?tab=membership&plan=vip-monthly');
  });

  it('keeps the creator styles out of the shared Go VIP panel', () => {
    const css = readFileSync('src/components/customization/AvatarCreator.css', 'utf8');
    // A bare `.av-create p` or `.av-create button` beats the panel's own rules:
    // it put the text against the button and drew a plain grey button.
    expect(css).not.toMatch(/^\.av-create (p|button)\s*[,{]/m);
    expect(css.match(/^\.av-create (p|button):where\(:not\(\.member-lock \*\)\)/gm)).toHaveLength(
      3
    );
  });
});
