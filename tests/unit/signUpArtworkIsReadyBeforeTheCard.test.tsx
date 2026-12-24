/**
 * THE SIGN UP CARD OPENS WITH ITS ARTWORK (2026-12-24).
 *
 * The artwork arrived after the card had drawn its rows and focused Confirm,
 * and pushed Confirm off the screen. Even with the module cached, React.lazy
 * suspends for one frame, so the card has to be handed the loaded component.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('../../src/services/WalletService', () => ({
  WalletService: { readPlayerBalance: vi.fn(async () => ({ balance: 500, source: 'rpc' })) },
}));
vi.mock('../../src/lib/supabase', () => ({ supabase: { from: vi.fn() } }));

const pictures: string[] = [];
class FakeImage {
  referrerPolicy = '';
  onerror: (() => void) | null = null;
  set src(value: string) {
    pictures.push(value);
  }
}
const event = { id: 'e-1', name: 'Nightly 50K', buy_in_amount: 10, buy_in_fee: 1 };

beforeEach(() => {
  pictures.length = 0;
  vi.resetModules();
  vi.stubGlobal('Image', FakeImage);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('draws the artwork in the first frame once the event was preloaded', async () => {
  const { preloadSignUpArtwork, readySignUpArtwork } =
    await import('../../src/components/tournament/signUpArtwork');
  const { signUpDialog, SignUpHost } = await import('../../src/components/tournament/signUpDialog');
  preloadSignUpArtwork(event);
  await vi.waitFor(() => expect(readySignUpArtwork()).not.toBeNull());
  await vi.waitFor(() => expect(pictures).toHaveLength(1));
  render(<SignUpHost />);
  // A synchronous act: no promise, so no lazy import, can settle inside it.
  act(() => {
    void signUpDialog({
      name: event.name,
      buyInAmount: 10,
      buyInFee: 1,
      unitCents: 1,
      artworkTournament: event,
    });
  });
  const art = screen.getByRole('dialog').querySelector('.mtt-scene');
  expect(art).not.toBeNull();
  // The picture fetched ahead is the one the card draws.
  expect(art!.outerHTML).toContain(pictures[0]);
});

it('fetches a picture once however often the event is opened', async () => {
  const { preloadSignUpArtwork } = await import('../../src/components/tournament/signUpArtwork');
  preloadSignUpArtwork(event);
  await vi.waitFor(() => expect(pictures).toHaveLength(1));
  preloadSignUpArtwork({ ...event });
  preloadSignUpArtwork(null);
  await new Promise((done) => setTimeout(done, 20));
  expect(pictures).toHaveLength(1);
});

it('never pulls the artwork catalogue into the initial bundle', () => {
  for (const file of [
    'src/components/tournament/signUpArtwork.ts',
    'src/components/tournament/signUpDialog.tsx',
    'src/hooks/useTournamentRegistration.ts',
  ]) {
    const source = readFileSync(resolve(__dirname, '../..', file), 'utf8');
    expect(source, file).not.toMatch(/^import (?!type)[^;]*MttArtwork'/m);
  }
});
