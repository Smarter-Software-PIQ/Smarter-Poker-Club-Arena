import { readFileSync } from 'node:fs';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mock = vi.hoisted(() => ({
  requested: false,
  review: vi.fn(),
  reload: vi.fn(),
}));
vi.mock('../../src/lib/supabase', () => ({ supabase: {} }));
vi.mock('../../src/hooks/useAuthUser', () => ({ useAuthUser: () => ({ user: { id: 'player' } }) }));
vi.mock('../../src/hooks/usePromoPlayThrough', () => ({
  usePromoPlayThrough: () => ({
    requested: mock.requested,
    loading: false,
    summary: null,
    error: mock.requested ? 'Unavailable' : null,
    reload: mock.reload,
  }),
}));
vi.mock('../../src/hooks/useMemberPromoPlayThrough', () => ({
  useMemberPromoPlayThrough: () => ({
    requested: false,
    loading: false,
    members: null,
    reload: mock.reload,
  }),
}));
vi.mock('../../src/services/PromoIntegrityService', () => ({
  readPromoIntegrityReview: mock.review,
  releasePromoIntegrityCase: vi.fn(),
}));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));

import { PromoPlayThroughProgress } from '../../src/components/wallet/PromoPlayThroughProgress';
import { MemberPromoPlayThrough } from '../../src/components/club/MemberPromoPlayThrough';
import { MemberIntegrityReview } from '../../src/components/club/MemberIntegrityReview';

// Apply the actual owning stylesheet: a rule with no live caller would not fix
// the post-deploy hit-test failure. Native browser geometry remains covered by
// tests/e2e/mobile-tap-targets.spec.ts; happy-dom can verify the applied minimum.
const css = readFileSync('src/components/wallet/PromoPlayThroughProgress.css', 'utf8');
let sheet: HTMLStyleElement;
beforeEach(() => {
  mock.requested = false;
  mock.reload.mockReset();
  mock.review.mockReset().mockRejectedValue(new Error('Unavailable'));
  sheet = document.createElement('style');
  sheet.textContent = css;
  document.head.append(sheet);
});
afterEach(() => {
  cleanup();
  sheet.remove();
});

function expectThumbTarget(button: HTMLElement) {
  const style = getComputedStyle(button);
  expect(parseFloat(style.minHeight)).toBeGreaterThanOrEqual(44);
  expect(parseFloat(style.minWidth)).toBeGreaterThanOrEqual(44);
  expect(['absolute', 'fixed']).not.toContain(style.position);
}

describe('promo controls reserve their own thumb target', () => {
  it('the wallet progress request applies the shared minimum', () => {
    render(<PromoPlayThroughProgress clubId="club" />);
    expectThumbTarget(screen.getByRole('button', { name: 'Check Promo Progress' }));
  });
  it('the player record progress request applies the same minimum', () => {
    render(<MemberPromoPlayThrough clubId="club" userId="player" revision={0} />);
    expectThumbTarget(screen.getByRole('button', { name: 'Check Promo Progress' }));
  });
  it('a short Retry label remains reachable inside its error paragraph', () => {
    mock.requested = true;
    render(<PromoPlayThroughProgress clubId="club" />);
    expectThumbTarget(screen.getByRole('button', { name: 'Retry' }));
  });
  it('the source-review caller keeps the target when its read fails', async () => {
    render(
      <MemberIntegrityReview clubId="club" userId="player" revision={0} onChanged={() => {}} />
    );
    expectThumbTarget(await screen.findByRole('button', { name: 'Retry Source Review' }));
  });
});
