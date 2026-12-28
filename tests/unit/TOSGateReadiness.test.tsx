import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  status: 'accepted' as 'accepted' | 'not_accepted' | 'unknown',
  getTOSStatus: vi.fn(),
  refused: vi.fn(),
}));

vi.mock('../../src/hooks/useAuthUser', () => ({
  useAuthUser: () => ({ user: { id: 'certification-user' }, isHydrating: false }),
}));

vi.mock('../../src/services/ProfileService', () => ({
  profileService: { getTOSStatus: mocks.getTOSStatus },
}));

vi.mock('../../src/components/legal/TOSAcceptanceModal', () => ({
  default: ({ onAccept }: { onAccept: () => Promise<void> }) => (
    <button data-testid="terms-modal" onClick={() => void onAccept().catch(mocks.refused)}>
      Terms Must Be Accepted
    </button>
  ),
}));

vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    auth: { getSession: async () => ({ data: { session: { access_token: 't' } }, error: null }) },
  },
}));

vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('../../src/utils/uuid', () => ({ uuid: () => 'idempotency-key' }));

import TOSGuard from '../../src/components/legal/TOSGuard';

function renderGuard() {
  return render(
    <MemoryRouter initialEntries={['/notifications']}>
      <TOSGuard>
        <div data-testid="protected-app">Protected App</div>
      </TOSGuard>
    </MemoryRouter>
  );
}

describe('Terms gate readiness is published by the gate that owns it', () => {
  beforeEach(() => {
    mocks.status = 'accepted';
    mocks.getTOSStatus.mockReset();
    mocks.getTOSStatus.mockImplementation(async () => mocks.status);
  });

  it('publishes accepted only after the canonical status read answers', async () => {
    renderGuard();

    await waitFor(() =>
      expect(document.querySelector('[data-tos-gate-status="accepted"]')).not.toBeNull()
    );
    expect(screen.getByTestId('protected-app')).toBeTruthy();
    expect(screen.queryByTestId('terms-modal')).toBeNull();
    expect(mocks.getTOSStatus).toHaveBeenCalledWith('certification-user');
  });

  it('publishes not_accepted while the outer gate replaces the protected app', async () => {
    mocks.status = 'not_accepted';
    renderGuard();

    await waitFor(() =>
      expect(document.querySelector('[data-tos-gate-status="not_accepted"]')).not.toBeNull()
    );
    expect(await screen.findByTestId('terms-modal')).toBeTruthy();
    expect(screen.queryByTestId('protected-app')).toBeNull();
  });

  it('publishes an unavailable decision without calling it accepted', async () => {
    mocks.status = 'unknown';
    renderGuard();

    await waitFor(() =>
      expect(document.querySelector('[data-tos-gate-status="unknown"]')).not.toBeNull()
    );
    expect(screen.getByTestId('protected-app')).toBeTruthy();
    expect(document.querySelector('[data-tos-gate-status="accepted"]')).toBeNull();
  });

  it('an older tab lets in a player who accepted newer Terms elsewhere, and nobody else', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () => new Response('{"error":"current_terms_revision_required"}', { status: 400 })
      )
    );
    mocks.refused.mockReset();
    mocks.status = 'not_accepted';
    renderGuard();
    fireEvent.click(await screen.findByTestId('terms-modal'));
    await waitFor(() => expect(mocks.refused).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId('protected-app')).toBeNull();

    mocks.status = 'accepted';
    fireEvent.click(screen.getByTestId('terms-modal'));
    expect(await screen.findByTestId('protected-app')).toBeTruthy();
    vi.unstubAllGlobals();
  });
});
