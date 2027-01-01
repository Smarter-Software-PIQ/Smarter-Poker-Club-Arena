import { fireEvent, render as mount, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// A refused player is offered the VIP page, so the gallery needs a router.
const render = (ui: React.ReactElement) => mount(ui, { wrapper: MemoryRouter });

const mocks = vi.hoisted(() => ({
  close: vi.fn(),
  changed: vi.fn(),
  setUserAvatar: vi.fn(),
  setCosmetics: vi.fn(),
  getCosmeticCatalog: vi.fn(),
  getCosmetics: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn() },
}));

const vip = vi.hoisted(() => ({ isMember: false, isVIP: false, known: true }));
// Creation is off for players (tests/custom-avatar-creation-is-off.law.test.tsx). The creator
// stays proven here with its switch on, so turning it back on is not a rebuild.
vi.mock('../../src/components/customization/customAvatarCreation', () => ({
  CUSTOM_AVATAR_CREATION_OPEN: true,
}));
vi.mock('../../src/hooks/useVIP', () => ({ useVIPStatus: () => vip }));
vi.mock('../../src/lib/authToken', () => ({ getFreshAccessToken: async () => 'fixture' }));
vi.mock('../../src/lib/authUtils', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/authUtils')>()),
  readLocalSession: () => ({ userId: 'user-1' }),
}));
vi.mock('../../src/lib/ownProfile', () => ({ invalidateOwnProfileCache: vi.fn() }));
vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    from: () => ({
      select: () => ({
        eq: () => ({ order: () => ({ abortSignal: async () => ({ data: [], error: null }) }) }),
      }),
    }),
    storage: {
      from: () => ({
        getPublicUrl: (key: string) => ({ data: { publicUrl: 'https://example.test/' + key } }),
      }),
    },
  },
}));
vi.mock('../../src/components/common/Toast', () => ({ useToast: () => mocks.toast }));
vi.mock('../../src/services/SoundService', () => ({
  haptic: { light: vi.fn(), medium: vi.fn() },
}));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('../../src/core/MasterBus', () => ({
  masterBus: { emit: vi.fn(), subscribe: vi.fn(() => () => undefined) },
}));
vi.mock('../../src/services/AvatarService', () => ({
  normalizeAvatarUrl: (url: string) =>
    url.replace(/^\/avatars\/(vip|free)\/([^/.]+)\.webp$/, '/avatars/table/$1_$2@2x.webp'),
  avatarService: {
    getAvatarLibraryResult: vi.fn().mockResolvedValue({
      avatars: [
        {
          id: 'free-people-001',
          name: 'Club Captain',
          imageUrl: 'https://example.test/captain.png',
          thumbUrl: 'https://example.test/captain-thumb.png',
          category: 'free',
        },
      ],
      presetsFailed: false,
      customFailed: false,
    }),
    getCosmeticCatalog: mocks.getCosmeticCatalog,
    getCosmetics: mocks.getCosmetics,
    setUserAvatar: mocks.setUserAvatar,
    setCosmetics: mocks.setCosmetics,
  },
}));

import { avatarService } from '../../src/services/AvatarService';
import { AvatarGallery } from '../../src/components/customization/AvatarGallery';
import { ALL_COSMETICS } from '../../src/cosmetics/avatarCosmetics';
import { useUserStore } from '../../src/stores/useUserStore';

function renderGallery(isVip = false) {
  Object.assign(vip, { isMember: isVip, isVIP: isVip });
  return render(
    <AvatarGallery
      isOpen
      onClose={mocks.close}
      userId="user-1"
      currentAvatarUrl="https://example.test/current.png"
      onAvatarChanged={mocks.changed}
    />
  );
}

describe('AvatarGallery busy-dismiss guards', () => {
  beforeEach(() => {
    localStorage.clear();
    useUserStore.setState({ user: { id: 'user-1' } as any });
    mocks.close.mockReset();
    mocks.changed.mockReset();
    mocks.setUserAvatar.mockReset();
    mocks.setCosmetics.mockReset();
    mocks.getCosmeticCatalog.mockResolvedValue({
      cosmetics: ALL_COSMETICS.map((cosmetic) => ({ ...cosmetic, isOwned: true })),
      ok: true,
    });
    mocks.getCosmetics.mockResolvedValue({ frame: null, aura: null, ok: true });
    mocks.toast.success.mockReset();
    mocks.toast.error.mockReset();
    document.body.style.overflow = '';
  });

  describe('in-page creator', () => {
    const url = 'https://example.test/generated/user-1_' + 'a'.repeat(32) + '.png';
    const fetcher = vi.fn();
    const open = vi.fn();
    const answer = (value: unknown, status = 200) =>
      new Response(JSON.stringify(value), { status });
    beforeEach(() => {
      vi.stubGlobal('open', open);
      vi.stubGlobal('fetch', fetcher);
      fetcher.mockReset();
      Object.defineProperties(HTMLDialogElement.prototype, {
        showModal: {
          configurable: true,
          value: function (this: HTMLDialogElement) {
            this.open = true;
          },
        },
        close: {
          configurable: true,
          value: function (this: HTMLDialogElement) {
            this.open = false;
          },
        },
      });
    });
    afterEach(() => {
      expect(open).not.toHaveBeenCalled();
      vi.unstubAllGlobals();
      Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal');
      Reflect.deleteProperty(HTMLDialogElement.prototype, 'close');
    });
    it('creates inside the current page, retains a failed save for retry and applies the verified receipt once', async () => {
      const location = window.location.href;
      fetcher
        .mockResolvedValueOnce(answer({ status: 'granted', hasAccess: true, isVip: true }))
        .mockResolvedValueOnce(answer({ error: 'Try another description' }, 422))
        .mockResolvedValueOnce(answer({ success: true, imageUrl: url }))
        .mockResolvedValueOnce(
          answer({ success: true, avatar: { id: 'other', image_url: 'wrong' } })
        )
        .mockResolvedValueOnce(answer({ success: true, avatar: { id: 'fox', image_url: url } }));
      renderGallery(true);
      fireEvent.click(await screen.findByRole('button', { name: 'Create VIP Avatar' }));
      expect(await screen.findByRole('dialog', { name: 'Create VIP Avatar' })).toBeVisible();
      const step = await screen.findByRole('button', { name: 'Generate Avatar' });
      await waitFor(() => expect(step).toBeDisabled());
      fireEvent.click(screen.getByRole('button', { name: 'Fox' }));
      fireEvent.click(step);
      expect(await screen.findByRole('alert')).toHaveTextContent('Try another description');
      fireEvent.click(step);
      const img = await screen.findByAltText('Generated Poker Avatar');
      const save = screen.getByRole('button', { name: 'Save And Use In Arena' });
      expect(save).toBeDisabled();
      fireEvent.load(img);
      fireEvent.click(save);
      await screen.findByText('Save Not Confirmed. Retry This Preview.');
      expect(mocks.changed).not.toHaveBeenCalled();
      vi.mocked(avatarService.getAvatarLibraryResult).mockResolvedValueOnce({
        avatars: [
          {
            id: 'fox',
            name: 'Fox',
            imageUrl: url,
            thumbUrl: url,
            category: 'custom',
            isOwned: true,
          },
        ],
        presetsFailed: false,
        customFailed: false,
        equippedCreation: url,
      });
      fireEvent.click(screen.getByRole('button', { name: 'Retry Save' }));
      await screen.findByRole('button', { name: /Fox/ });
      expect(screen.getByRole('tab', { name: /Mine/ })).toHaveAttribute('aria-selected', 'true');
      expect(mocks.changed).toHaveBeenCalledExactlyOnceWith(url);
      expect(mocks.setUserAvatar).not.toHaveBeenCalled();
      expect(fetcher.mock.calls.map((c) => new URL(c[0]).pathname)).toEqual([
        '/api/gates/feature-access',
        '/api/avatar/generate-from-text',
        '/api/avatar/generate-from-text',
        '/api/avatar/accept',
        '/api/avatar/accept',
      ]);
      expect(fetcher.mock.calls[3][1].body).toBe(fetcher.mock.calls[4][1].body);
      expect(window.location.href).toBe(location);
    });
    it('retries an unavailable access check and returns to the same gallery after denial', async () => {
      fetcher
        .mockRejectedValueOnce(new Error('offline'))
        .mockResolvedValueOnce(answer({ status: 'denied', hasAccess: false, isVip: false }));
      renderGallery();
      fireEvent.click(await screen.findByRole('button', { name: 'Create Custom Avatar' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Try Again' }));
      await screen.findByText(/Active Avatar Pass/);
      expect(screen.queryByText('Generate Avatar')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Back To Gallery' }));
      await screen.findByRole('dialog', { name: 'Avatar Gallery' });
      expect(mocks.close).not.toHaveBeenCalled();
    });
  });
  it('blocks Escape, backdrop click, X button, and Done while avatar save is in flight', async () => {
    let resolveSave!: (ok: boolean) => void;
    mocks.setUserAvatar.mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          resolveSave = resolve;
        })
    );

    renderGallery();
    fireEvent.click(await screen.findByRole('button', { name: 'Club Captain' }));

    const closeBtn = screen.getByRole('button', { name: 'Close' });
    await waitFor(() => expect(closeBtn).toBeDisabled());

    fireEvent.keyDown(document, { key: 'Escape' });
    const overlay = document.querySelector('.avatar-gallery-overlay') as HTMLElement;
    fireEvent.click(overlay);
    fireEvent.click(closeBtn);
    expect(mocks.close).not.toHaveBeenCalled();

    resolveSave(true);
    await waitFor(() => expect(closeBtn).toBeEnabled());

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(mocks.close).toHaveBeenCalledTimes(1);
  });

  it('blocks Escape, backdrop click, and X button while cosmetic save is in flight', async () => {
    let resolveCosmetic!: (res: { ok: boolean }) => void;
    mocks.setCosmetics.mockImplementation(
      () =>
        new Promise<{ ok: boolean }>((resolve) => {
          resolveCosmetic = resolve;
        })
    );

    renderGallery();
    fireEvent.click(await screen.findByRole('tab', { name: 'Style (20)' }));
    fireEvent.click(screen.getByRole('button', { name: 'Obsidian Frame, Owned' }));

    const closeBtn = screen.getByRole('button', { name: 'Close' });
    await waitFor(() => expect(closeBtn).toBeDisabled());

    fireEvent.keyDown(document, { key: 'Escape' });
    const overlay = document.querySelector('.avatar-gallery-overlay') as HTMLElement;
    fireEvent.click(overlay);
    fireEvent.click(closeBtn);
    expect(mocks.close).not.toHaveBeenCalled();

    resolveCosmetic({ ok: true });
    await waitFor(() => expect(closeBtn).toBeEnabled());

    fireEvent.click(closeBtn);
    expect(mocks.close).toHaveBeenCalledTimes(1);
  });
});
