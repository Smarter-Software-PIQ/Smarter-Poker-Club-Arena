import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import FeedbackForm, {
  flushPendingFeedbackQueue,
  readPendingFeedbackQueue,
} from '../../src/components/support/FeedbackForm';
import HelpPage from '../../src/pages/HelpPage';
import FairGamingPage from '../../src/pages/legal/FairGamingPage';
import PrivacyPolicyPage from '../../src/pages/legal/PrivacyPolicyPage';
import PromotionsPage from '../../src/pages/legal/PromotionsPage';
import TermsOfServicePage from '../../src/pages/legal/TermsOfServicePage';

import { resolveSeo } from '../../src/lib/seo';
const mocks = vi.hoisted(() => ({
  insert: vi.fn(),
  storageUpload: vi.fn(),
  storagePublicUrl: vi.fn(),
  reportError: vi.fn(),
  recentBreadcrumbs: [] as string[],
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('../../src/hooks/useAuthUser', () => ({
  useAuthUser: () => ({ user: { id: 'player-1' } }),
}));

vi.mock('../../src/hooks/useSystemHealth', () => ({
  useSystemHealth: () => ({
    health: {
      status: 'ok',
      supabase: 'ok',
      latencyMs: 42,
      timestamp: '2026-08-29T00:00:00.000Z',
      version: 'test',
    },
    isChecking: false,
    retry: vi.fn(),
  }),
}));

vi.mock('../../src/components/common/Toast', () => ({
  useToast: () => ({
    success: mocks.toastSuccess,
    error: mocks.toastError,
  }),
}));

vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    from: () => ({ insert: mocks.insert }),
    storage: {
      from: () => ({
        upload: mocks.storageUpload,
        getPublicUrl: mocks.storagePublicUrl,
      }),
    },
  },
}));

vi.mock('../../src/utils/errorReporter', () => ({
  reportError: mocks.reportError,
}));

vi.mock('../../src/utils/diagnosticBreadcrumbs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/utils/diagnosticBreadcrumbs')>();
  return {
    ...actual,
    getRecentErrorBreadcrumbs: () => mocks.recentBreadcrumbs,
  };
});

function renderRoute(node: ReactNode, path: string) {
  return render(<MemoryRouter initialEntries={[path]}>{node}</MemoryRouter>);
}

describe('Support And Trust Workspace', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    mocks.recentBreadcrumbs = [];
    mocks.insert.mockResolvedValue({ error: null });
    mocks.storageUpload.mockResolvedValue({ error: null });
    mocks.storagePublicUrl.mockImplementation((objectPath: string) => ({
      data: { publicUrl: `https://storage.smarter.poker/uploads/${objectPath}` },
    }));
  });

  it.each([
    ['Terms Of Service', '/legal/tos', <TermsOfServicePage />, 'CA-TOS-01'],
    ['Privacy Policy', '/legal/privacy', <PrivacyPolicyPage />, 'CA-PRV-01'],
    ['Fair Gaming Policy', '/legal/fair-gaming', <FairGamingPage />, 'CA-FGP-02'],
    ['Promotion Rules', '/legal/promotions', <PromotionsPage />, 'CA-PRM-02'],
  ])('renders %s as an indexed legal document', (title, path, page, documentCode) => {
    renderRoute(page, path);

    expect(screen.getByRole('heading', { level: 1, name: title })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Legal Center' })).toHaveAttribute('href', '/legal');
    // 2026-10-17: the hero (eyebrow, summary, metadata, seal) is gone; the
    // document code prints once, with the effective date, in the footer.
    expect(screen.getByText(new RegExp(`^${documentCode} · Effective `))).toBeInTheDocument();
    // #SmarterDesign (2026-11-28): the title is the arena mast's h1, and the
    // mast carries the page's one chrome "?".
    expect(
      screen.getByRole('heading', { level: 1, name: title }).closest('.arena-workspace-mast')
    ).not.toBeNull();
    expect(screen.getAllByRole('button', { name: 'Page Help' })).toHaveLength(1);
    expect(screen.getByRole('navigation', { name: `${title} Sections` })).toBeInTheDocument();
    expect(screen.getByRole('article', { name: title })).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'Legal Documents' })).toBeInTheDocument();
  });

  it('removes unsupported certification claims from the fair gaming policy', () => {
    renderRoute(<FairGamingPage />, '/legal/fair-gaming');

    expect(screen.getByText(/Cryptographically Secure Random Values/i)).toBeInTheDocument();
    expect(screen.getByText(/Equity Simulations Use Separate/i)).toBeInTheDocument();
    expect(screen.queryByText(/Certified Random Number Generator/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Regular Third-Party Audits/i)).not.toBeInTheDocument();
  });

  it('uses live reward destinations instead of frozen promotion values', () => {
    renderRoute(<PromotionsPage />, '/legal/promotions');

    expect(screen.getByRole('link', { name: 'Promotions' })).toHaveAttribute('href', '/promotions');
    expect(screen.getByRole('link', { name: 'Bonuses' })).toHaveAttribute('href', '/bonuses');
    expect(screen.getByRole('link', { name: 'Rakeback' })).toHaveAttribute('href', '/rakeback');
    expect(screen.getByRole('link', { name: 'VIP Status' })).toHaveAttribute('href', '/vip');
    expect(screen.queryByText(/Bronze VIP: 5% Rakeback/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Day 7: 1000 Chips/i)).not.toBeInTheDocument();
  });

  it('renders accurate help actions, live status, and stable searchable questions', () => {
    renderRoute(<HelpPage />, '/help');

    // The hero is gone (Dan 2026-10-17) and the page wears #SmarterDesign
    // (2026-11-28): the title is the arena mast's h1 and its sentence sits
    // behind the mast's chrome "?"; the support actions stay visible.
    expect(
      screen
        .getByRole('heading', { level: 1, name: 'Help Center' })
        .closest('.arena-workspace-mast')
    ).not.toBeNull();
    expect(screen.getAllByRole('button', { name: 'Page Help' })).toHaveLength(1);
    expect(screen.queryByText('Player Support Circuit')).not.toBeInTheDocument();
    expect(screen.queryByText(/Search Verified Poker Arena Guidance/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send Support Request' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Page Help' }));
    expect(
      within(screen.getByRole('dialog', { name: 'Help Center' })).getByText(
        'Search Verified Poker Arena Guidance, Check The Live Data Circuit, Or Send A Request Directly To Support.'
      )
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close Help' }));
    expect(screen.getByText('Systems Operational')).toBeInTheDocument();
    expect(screen.getByText('Supabase Responded In 42 Ms')).toBeInTheDocument();
    expect(screen.queryByText(/Geeves/i)).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Email Support' })).toHaveAttribute(
      'href',
      'mailto:support@smarter.poker'
    );

    const search = screen.getByRole('searchbox', { name: 'Search Help' });
    fireEvent.change(search, { target: { value: 'rakeback' } });
    expect(screen.getByText('Why Can A Bonus Or Rakeback Rate Change?')).toBeInTheDocument();
    expect(screen.queryByText('How Do I Change My Password?')).not.toBeInTheDocument();

    const question = screen.getByRole('button', {
      name: /Rewards Why Can A Bonus Or Rakeback Rate Change/i,
    });
    fireEvent.click(question);
    expect(question).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText(/Reward Amounts Come From The Live Offer/i)).toBeInTheDocument();
  });

  it('only confirms a support request after Supabase accepts it', async () => {
    const onClose = vi.fn();
    render(<FeedbackForm isOpen onClose={onClose} />);

    fireEvent.change(screen.getByLabelText('Description'), {
      target: { value: 'The tournament registration button did not respond.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send Support Request' }));

    await screen.findByRole('heading', { name: 'Support Request Sent' });
    expect(mocks.insert).toHaveBeenCalledWith(
      expect.objectContaining({
        user_id: 'player-1',
        category: 'bug',
        description: expect.stringMatching(
          /^The tournament registration button did not respond\.\n\nRoute: .+\nBuild: .+\nViewport: \d+x\d+ @/
        ),
      })
    );
    expect(mocks.toastSuccess).toHaveBeenCalledWith('Support Request Sent');
  });

  it('keeps the request open and gives a recovery path when Supabase rejects it', async () => {
    mocks.insert.mockResolvedValue({ error: new Error('RLS rejected insert') });
    render(<FeedbackForm isOpen onClose={vi.fn()} />);

    fireEvent.change(screen.getByLabelText('Description'), {
      target: { value: 'Account support request.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send Support Request' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Support Request Could Not Be Sent');
    expect(screen.queryByRole('heading', { name: 'Support Request Sent' })).not.toBeInTheDocument();
    expect(mocks.reportError).toHaveBeenCalled();
    expect(mocks.toastError).toHaveBeenCalledWith('Support Request Not Sent');
  });

  it('exposes a labelled dialog and keeps every category state explicit', () => {
    render(<FeedbackForm isOpen onClose={vi.fn()} />);

    const dialog = screen.getByRole('dialog', { name: 'Send Support Request' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    const suggestion = within(dialog).getByRole('button', { name: 'Suggestion' });
    fireEvent.click(suggestion);
    expect(suggestion).toHaveAttribute('aria-pressed', 'true');
    expect(within(dialog).getByRole('button', { name: 'Bug' })).toHaveAttribute(
      'aria-pressed',
      'false'
    );
  });

  it('blocks Escape, backdrop, X, Cancel, and double-submit while FeedbackForm is sending', async () => {
    let resolveInsert!: (v: { error: null }) => void;
    mocks.insert.mockImplementationOnce(
      () =>
        new Promise<{ error: null }>((resolve) => {
          resolveInsert = resolve;
        })
    );
    const onClose = vi.fn();
    const { container } = render(<FeedbackForm isOpen onClose={onClose} />);

    fireEvent.change(screen.getByLabelText('Description'), {
      target: { value: 'Double click test report.' },
    });
    const form = container.querySelector('form')!;
    fireEvent.submit(form);
    // Second submit while in-flight is ignored
    fireEvent.submit(form);
    expect(mocks.insert).toHaveBeenCalledTimes(1);

    // Escape, backdrop click, X button, and Cancel must not dismiss while loading
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.mouseDown(container.querySelector('.feedback-overlay')!);
    fireEvent.click(screen.getByRole('button', { name: 'Close Support Request' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).not.toHaveBeenCalled();

    resolveInsert({ error: null });
    await screen.findByRole('heading', { name: 'Support Request Sent' });

    // Escape works again after submission settles
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('sets a useful document title for support', async () => {
    // Derived from the route's own head rather than pinned: the point is
    // that the page sets the title its head declares, so the tab does not
    // change on hydration. Pinning the literal broke the day the public
    // titles were prefixed with the product name (AEO phase 3, 2026-09-18).
    renderRoute(<HelpPage />, '/help');
    const expected = `${resolveSeo('/help').title} | Smarter.Poker`;
    await waitFor(() => expect(document.title).toBe(expected));
  });

  it('scrubs hole cards, JWTs, bearer tokens, and emails from breadcrumbs and attaches optional screenshots', async () => {
    const actualBreadcrumbs = await vi.importActual<
      typeof import('../../src/utils/diagnosticBreadcrumbs')
    >('../../src/utils/diagnosticBreadcrumbs');
    const scrubbed = actualBreadcrumbs.sanitizeDiagnosticBreadcrumbText(
      'hole_cards=["Ah","Kd"] dealt A♠ K♦ AhKd player@smarter.poker Bearer secret.jwt.tok eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig access_token=topsecret'
    );
    expect(scrubbed).not.toContain('AhKd');
    expect(scrubbed).not.toContain('A♠');
    expect(scrubbed).not.toContain('K♦');
    expect(scrubbed).not.toContain('player@smarter.poker');
    expect(scrubbed).not.toContain('eyJhbGci');
    expect(scrubbed).not.toContain('topsecret');
    expect(scrubbed).toContain('hole_cards=[redacted]');

    mocks.recentBreadcrumbs = ['02:15:00 ERROR TablePage Action Timeout'];
    const { container } = render(<FeedbackForm isOpen onClose={vi.fn()} />);

    const fileInput = container.querySelector('#support-request-screenshot') as HTMLInputElement;
    const pngFile = new File([new Uint8Array([137, 80, 78, 71])], 'table-freeze.png', {
      type: 'image/png',
    });
    fireEvent.change(fileInput, { target: { files: [pngFile] } });
    await screen.findByTestId('feedback-screenshot-preview');

    fireEvent.change(screen.getByLabelText('Description'), {
      target: { value: 'Action buttons froze after reconnect.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send Support Request' }));

    await screen.findByRole('heading', { name: 'Support Request Sent' });
    expect(mocks.storageUpload).toHaveBeenCalledTimes(1);
    const insertedPayload = mocks.insert.mock.calls[0][0];
    expect(insertedPayload.screenshot_url).toMatch(
      /^https:\/\/storage\.smarter\.poker\/uploads\/feedback\/player-1\/[0-9a-f-]+\.jpg$/
    );
    expect(insertedPayload.description).toContain(
      'Breadcrumbs: 02:15:00 ERROR TablePage Action Timeout'
    );
    expect(insertedPayload.description).toContain(`Screenshot: ${insertedPayload.screenshot_url}`);
  });

  it('queues support requests in account-scoped localStorage on network drop and flushes idempotently on reconnect', async () => {
    mocks.insert.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    render(<FeedbackForm isOpen onClose={vi.fn()} />);

    fireEvent.change(screen.getByLabelText('Description'), {
      target: { value: 'Lost Wi-Fi mid-hand while reporting bug.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send Support Request' }));

    await screen.findByRole('heading', { name: 'Support Request Saved Offline' });
    expect(mocks.toastSuccess).toHaveBeenCalledWith('Support Request Saved Offline');
    const queued = readPendingFeedbackQueue('player-1');
    expect(queued).toHaveLength(1);

    // Reconnect flush delivers the queued item with its stable UUID and clears the queue.
    mocks.insert.mockResolvedValueOnce({ error: null });
    const flushedCount = await flushPendingFeedbackQueue('player-1');
    expect(flushedCount).toBe(1);
    expect(readPendingFeedbackQueue('player-1')).toHaveLength(0);
    expect(mocks.insert).toHaveBeenLastCalledWith(
      expect.objectContaining({
        id: queued[0].id,
        user_id: 'player-1',
      })
    );
  });
});
