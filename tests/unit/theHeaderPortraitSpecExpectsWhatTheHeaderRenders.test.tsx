import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import GlobalHeader from '@/components/navigation/GlobalHeader';
import {
  HEADER_PORTRAIT_HUB_ORIGIN,
  expectedHeaderPortraitSrc,
} from '../e2e/support/headerPortraitSource';

/**
 * The production Table Studio spec asserts the exact `src` of the global
 * header portrait. On 2026-12-12 (#13267) the header began prefixing the World
 * Hub origin to relative /avatars/* paths. The header's own component test was
 * updated in that pull request; the production spec, which runs only after a
 * deploy, kept the relative literal and failed in Post-Deploy E2E.
 *
 * This file renders the real header before merge against the one function the
 * production spec derives its expectation from, so the two cannot drift apart
 * again without a red unit test.
 */

vi.mock('@/stores/useWalletStore', () => ({
  useWalletStore: () => ({ loadBalances: vi.fn(), loadDiamonds: vi.fn() }),
}));

const headerData = vi.hoisted(() => ({
  avatarUrl: '',
  isVipActive: false,
  notificationCount: 0,
  unreadMessages: 0,
  loadOnce: vi.fn(),
  setAvatarUrl: vi.fn(),
  setUnreadMessages: vi.fn(),
  clearUnreadNotifications: vi.fn().mockResolvedValue(true),
  clearUnreadMessages: vi.fn().mockResolvedValue(true),
}));

vi.mock('@/stores/useHeaderDataStore', () => ({
  useHeaderDataStore: () => headerData,
}));
vi.mock('@/hooks/useAuthUser', () => ({
  useAuthUser: () => ({ user: { id: 'test-user-123' } }),
}));
vi.mock('@/core/MasterBus', () => ({
  masterBus: { emit: vi.fn(), on: vi.fn(), off: vi.fn() },
}));
vi.mock('@/hooks/useMasterBusSubscription', () => ({
  useMasterBusSubscription: vi.fn(),
}));

const ROOT = join(__dirname, '..', '..');
const SPEC_PATH = 'tests/e2e/production-customization-realtime.spec.ts';
const spec = readFileSync(join(ROOT, SPEC_PATH), 'utf8');

const renderedPortraitSrc = (storedUrl: string) => {
  headerData.avatarUrl = storedUrl;
  const view = render(
    <MemoryRouter>
      <GlobalHeader />
    </MemoryRouter>
  );
  const src = screen
    .getByRole('button', { name: 'My Profile' })
    .querySelector('span > img')
    ?.getAttribute('src');
  view.unmount();
  return src;
};

describe('the production header portrait expectation matches the header', () => {
  beforeEach(() => {
    headerData.avatarUrl = '';
  });

  // The two values the production spec stores and then looks for in the header.
  const specStoredPortraits = [...spec.matchAll(/Portrait = '([^']+)'/g)].map((m) => m[1]);

  it('reads the stored portraits out of the production spec', () => {
    expect(specStoredPortraits).toEqual([
      '/avatars/table/free_samurai@2x.webp',
      '/avatars/table/free_shark@2x.webp',
    ]);
  });

  it.each([
    '/avatars/table/free_samurai@2x.webp',
    '/avatars/table/free_shark@2x.webp',
    '/avatars/free/owl.png',
    'https://example.supabase.co/storage/v1/object/public/avatars/a.png',
    'https://example.supabase.co/storage/v1/object/public/custom/a.webp',
  ])('the header renders %s exactly where the spec helper says', (storedUrl) => {
    expect(renderedPortraitSrc(storedUrl)).toBe(expectedHeaderPortraitSrc(storedUrl));
  });

  it('library art is drawn from the World Hub origin, where the files live', () => {
    expect(HEADER_PORTRAIT_HUB_ORIGIN).toBe('https://smarter.poker');
    expect(renderedPortraitSrc('/avatars/table/free_samurai@2x.webp')).toBe(
      'https://smarter.poker/avatars/table/free_samurai@2x.webp'
    );
  });

  it('the production spec derives its expected src from the helper and compares it exactly', () => {
    expect(spec).toContain(
      "import { expectedHeaderPortraitSrc } from './support/headerPortraitSource';"
    );
    const helper = spec.slice(
      spec.indexOf('async function expectHeaderPortrait('),
      spec.indexOf('function preview(')
    );
    expect(helper).toContain('const rendered = expectedHeaderPortraitSrc(storedUrl);');
    expect(helper).toContain("toHaveAttribute('src', rendered");
    expect(helper).toContain('image.currentSrc');
    expect(helper).toContain('image.naturalWidth > 0');
    // Exact comparison only: no pattern, suffix or substring match on the address.
    expect(helper).not.toMatch(/toHaveAttribute\('src',\s*(?:\/|new RegExp)/);
    expect(helper).not.toMatch(/endsWith|includes\(|toContain\(|toMatch\(/);
  });
});
