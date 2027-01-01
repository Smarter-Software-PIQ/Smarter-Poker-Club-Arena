/**
 * CREATING A CUSTOM AVATAR IS OFF (Dan, 2026-12-31): "just hide the custom avatar
 * creation for now... Hid it everywhere it currently exists so nobody has access to it".
 * The same day: "NOBODY CAN CREATE A CUSTOM AVATAR ANYWHERE", so Quick Avatar is off too.
 * Portraits already saved stay in Mine and can be worn.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

const vip = vi.hoisted(() => ({ isMember: false, known: true }));
const library = vi.hoisted(() => ({ avatars: [] as object[] }));
vi.mock('../src/hooks/useVIP', () => ({ useVIPStatus: () => vip }));
vi.mock('../src/hooks/useVipIntroEligibility', async (load) => ({
  ...(await load<object>()),
  useVipIntroEligibility: () => ({
    eligible: null,
    reason: null,
    priceLine: null,
    reasonLine: null,
  }),
}));
vi.mock('../src/lib/supabase', () => ({ supabase: {} }));
vi.mock('../src/components/common/Toast', () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn() }),
}));
vi.mock('../src/services/SoundService', () => ({ haptic: { light: vi.fn(), medium: vi.fn() } }));
vi.mock('../src/services/AvatarService', () => ({
  normalizeAvatarUrl: (url: string) => url,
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
import { AvatarGallery } from '../src/components/customization/AvatarGallery';
import { CUSTOM_AVATAR_CREATION_OPEN } from '../src/components/customization/customAvatarCreation';

const show = () =>
  render(
    <MemoryRouter>
      <AvatarGallery isOpen userId="player" currentAvatarUrl="" onClose={vi.fn()} />
    </MemoryRouter>
  );
afterEach(() => {
  cleanup();
  library.avatars = [];
});

describe('custom avatar creation is off', () => {
  it('nobody is offered a way to create one, member or not', async () => {
    expect(CUSTOM_AVATAR_CREATION_OPEN).toBe(false);
    for (const isMember of [false, true]) {
      vip.isMember = isMember;
      show();
      fireEvent.click(screen.getByRole('tab', { name: /Mine/ }));
      expect(await screen.findByText('No Saved Avatars.')).toBeTruthy();
      expect(screen.queryByText(/Create|Quick Avatar|Your Photo Or Idea/)).toBeNull();
      cleanup();
    }
  });

  it('a saved portrait is still in Mine', async () => {
    library.avatars = [
      {
        id: 'fox',
        name: 'Fox',
        imageUrl: '/fox.png',
        thumbUrl: '/fox.png',
        category: 'custom',
        isOwned: true,
      },
    ];
    show();
    fireEvent.click(screen.getByRole('tab', { name: /Mine/ }));
    expect(await screen.findByRole('button', { name: /Fox/ })).toBeTruthy();
  });

  it('only the gallery can open the creator, and only through the switch', () => {
    const users = (readdirSync('src', { recursive: true }) as string[])
      .filter((file) => file.endsWith('.tsx'))
      .filter((file) =>
        /<Avatar(?:Creator|Examples|Customizer)\b/.test(readFileSync(`src/${file}`, 'utf8'))
      );
    // The creator itself shows the examples to a player it refuses.
    expect(users.map((file) => file.split('/').pop()).sort()).toEqual([
      'AvatarCreator.tsx',
      'AvatarGallery.tsx',
    ]);
    const gallery = readFileSync('src/components/customization/AvatarGallery.tsx', 'utf8');
    expect(gallery).toMatch(/if \(CUSTOM_AVATAR_CREATION_OPEN && creating\)/);
    expect(gallery).toMatch(
      /\{CUSTOM_AVATAR_CREATION_OPEN && showQuickAvatar && \(\s*<div className="ag-quick">\s*<AvatarCustomizer/
    );
  });
});
