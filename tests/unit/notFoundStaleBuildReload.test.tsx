import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  runningBuildId: vi.fn(() => '98f424515b1303309849124bd6275372d17d76b9'),
  hasLiveTables: vi.fn(() => false),
  readServedBuildInfo: vi.fn(async () => null as { sha: string; builtAt: number | null } | null),
  hardReload: vi.fn(),
}));

vi.mock('../../src/lib/appBase', () => ({
  IS_NATIVE_BUILD: false,
}));

vi.mock('../../src/lib/buildIdentity', () => ({
  DEV_BUILD_ID: 'dev',
  runningBuildId: () => mocks.runningBuildId(),
}));

vi.mock('../../src/lib/liveTableHold', () => ({
  hasLiveTables: () => mocks.hasLiveTables(),
}));

vi.mock('../../src/utils/lazyWithRetry', () => ({
  readServedBuildInfo: () => mocks.readServedBuildInfo(),
  hardReload: () => mocks.hardReload(),
}));

import NotFoundPage, { NOT_FOUND_RELOADED_FOR_KEY } from '../../src/pages/NotFoundPage';

describe('NotFoundPage stale-build recovery for newly published routes', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    mocks.runningBuildId.mockReturnValue('98f424515b1303309849124bd6275372d17d76b9');
    mocks.hasLiveTables.mockReturnValue(false);
    mocks.readServedBuildInfo.mockResolvedValue(null);
    mocks.hardReload.mockReset();
  });

  it('reloads once into the served build when an unknown route hits an older running bundle', async () => {
    mocks.readServedBuildInfo.mockResolvedValue({
      sha: 'a377c9713864d3281cdd3d9d361340bcd366d123',
      builtAt: Date.now(),
    });

    render(
      <MemoryRouter initialEntries={['/chip-review/ab1db8c4-7ba8-4b56-b1cf-e1b02c4ade6e']}>
        <NotFoundPage />
      </MemoryRouter>
    );

    await waitFor(() => expect(mocks.hardReload).toHaveBeenCalledTimes(1));
    expect(window.sessionStorage.getItem(NOT_FOUND_RELOADED_FOR_KEY)).toBe(
      'a377c9713864d3281cdd3d9d361340bcd366d123'
    );
  });

  it('does not loop if the tab already reloaded once for that served SHA', async () => {
    window.sessionStorage.setItem(
      NOT_FOUND_RELOADED_FOR_KEY,
      'a377c9713864d3281cdd3d9d361340bcd366d123'
    );
    mocks.readServedBuildInfo.mockResolvedValue({
      sha: 'a377c9713864d3281cdd3d9d361340bcd366d123',
      builtAt: Date.now(),
    });

    render(
      <MemoryRouter initialEntries={['/does-not-exist']}>
        <NotFoundPage />
      </MemoryRouter>
    );

    expect(await screen.findByText('This Arena Door Is Closed')).toBeInTheDocument();
    expect(mocks.hardReload).not.toHaveBeenCalled();
  });

  it('never reloads automatically while a live table is open', async () => {
    mocks.hasLiveTables.mockReturnValue(true);
    mocks.readServedBuildInfo.mockResolvedValue({
      sha: 'a377c9713864d3281cdd3d9d361340bcd366d123',
      builtAt: Date.now(),
    });

    render(
      <MemoryRouter initialEntries={['/chip-review/ab1db8c4-7ba8-4b56-b1cf-e1b02c4ade6e']}>
        <NotFoundPage />
      </MemoryRouter>
    );

    expect(await screen.findByText('This Arena Door Is Closed')).toBeInTheDocument();
    expect(mocks.hardReload).not.toHaveBeenCalled();
  });
});
