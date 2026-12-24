import { act, cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

const io = vi.hoisted(() => ({
  status: {} as unknown,
  balance: (_event: object) => undefined as void,
}));
vi.mock('../src/lib/supabase', () => ({
  supabase: {
    rpc: async (name: string) =>
      name === 'fn_bankroll_challenge_my_status'
        ? io.status
        : { data: { allowed: false }, error: null },
    auth: {
      getSession: async () => ({ data: { session: {} }, error: null }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => undefined } } }),
    },
  },
}));
vi.mock('../src/lib/authUtils', () => ({ hasLocalSession: () => true }));
vi.mock('../src/core/MasterBus', () => ({
  masterBus: {
    emit: vi.fn(),
    subscribeDebounced: (_event: string, heard: (event: object) => void) => {
      io.balance = heard;
      return () => undefined;
    },
  },
}));

import BankrollChallengePage from '../src/pages/BankrollChallengePage';

const active = {
  data: {
    signed_in: true,
    enrolled: true,
    status: 'active',
    wallet_balance: 412,
    target_amount: 1000,
  },
  error: null,
};
const refused = { data: null, error: new Error('refused') };
const open = () =>
  act(async () => {
    render(
      <MemoryRouter>
        <BankrollChallengePage />
      </MemoryRouter>
    );
  });

afterEach(cleanup);

describe('a balance change that cannot be re-read', () => {
  it('leaves the challenge progress already on screen', async () => {
    io.status = active;
    await open();
    expect(screen.getByText('Challenge In Progress')).toBeVisible();
    io.status = refused;
    await act(async () => io.balance({}));
    expect(screen.getByText('Challenge In Progress')).toBeVisible();
    expect(screen.getByText('412')).toBeVisible();
  });

  it('still says so when nothing was ever read', async () => {
    io.status = refused;
    await open();
    expect(screen.queryByText('Challenge In Progress')).toBeNull();
    expect(screen.getByRole('button', { name: /Try Again|Retry/ })).toBeVisible();
  });
});
