import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/services/featurePricingLoader', () => ({
  isPurchasable: () => true,
  loadFeaturePricing: () => Promise.resolve({}),
}));
vi.mock('../../src/services/VIPService', () => ({
  VIP_MONTHLY_ALLOWANCES: {
    rabbitHunts: 500,
    timeBankSeconds: 4000,
    timeBanks: 200,
    emojis: 1200,
    tags: 1000,
    throwables: 500,
  },
  FEATURE_PRICING: {
    rabbit_hunt: { cost: 5, usageType: 'per_use' },
    show_stack_bb: { cost: 0, usageType: 'per_session' },
    offline_protection: { cost: 0, usageType: 'per_session' },
    auto_time_bank: { cost: 0, usageType: 'per_session' },
    time_bank_seconds: { cost: 5, usageType: 'per_use' },
    emoji_pack: { cost: 1, usageType: 'permanent' },
    tag_pack: { cost: 1, usageType: 'permanent' },
    throwable: { cost: 1, usageType: 'per_use' },
  },
  featureCost: (feature: string, isVIP: boolean) => {
    const member: Record<string, number> = { rabbit_hunt: 5, time_bank_seconds: 5, throwable: 1 };
    const without: Record<string, number> = {
      rabbit_hunt: 10,
      time_bank_seconds: 15,
      throwable: 2,
      auto_time_bank: 30,
      offline_protection: 20,
    };
    return (isVIP ? member : without)[feature] ?? (feature === 'show_stack_bb' || isVIP ? 0 : 1);
  },
}));

import { VIPCardsModal } from '../../src/components/vip/VIPCardsModal';

afterEach(() => {
  cleanup();
  document.body.style.overflow = '';
});

describe('VIP Cards Modal', () => {
  it('prints the price this viewer pays: the member price with VIP, the other without', () => {
    const view = render(<VIPCardsModal isOpen onClose={vi.fn()} vipStatus="none" />);
    const price = (label: string) =>
      [...document.querySelectorAll('[role="row"]')]
        .find((row) => row.textContent?.includes(label))
        ?.querySelector('[data-pricing-revision]')?.textContent;
    expect(price('Rabbit Hunts')).toBe('10 / Per Use');
    expect(price('Auto Time Bank')).toBe('30 / Per Session');
    expect(price('Show Stack In BBs')).toBe('Free');
    view.rerender(<VIPCardsModal isOpen onClose={vi.fn()} vipStatus="vip" />);
    expect(price('Rabbit Hunts')).toBe('5 / Per Use');
    expect(price('Auto Time Bank')).toBe('Free');
  });

  it('escapes the isolated page so fixed navigation cannot cover the benefits dialog', () => {
    const view = render(
      <main style={{ isolation: 'isolate', position: 'relative' }}>
        <VIPCardsModal isOpen onClose={vi.fn()} vipStatus="lifetime" />
      </main>
    );
    const dialog = screen.getByRole('dialog', { name: 'Lifetime VIP' });
    expect(view.container.contains(dialog)).toBe(false);
    expect(dialog.closest('.vip-modal-overlay')?.parentElement).toBe(document.body);
  });

  it('shows the complete Lifetime digital entitlement without finite monthly meters', () => {
    render(<VIPCardsModal isOpen={true} onClose={vi.fn()} vipStatus="lifetime" />);

    expect(screen.getByRole('heading', { name: 'Lifetime VIP' })).toBeTruthy();
    expect(screen.getByText('Lifetime Membership Active')).toBeTruthy();
    expect(screen.getAllByText('Unlimited').length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText('All Digital Packs')).toHaveLength(2);
    expect(screen.getByText('All Cataloged Table Skins And Backgrounds')).toBeTruthy();
    expect(screen.getByText('All Cataloged Card Backs And Dealer Buttons')).toBeTruthy();
    expect(screen.getByText('All VIP Avatars, Frames, And Auras')).toBeTruthy();
    expect(screen.queryByText(/\/ Mo/)).toBeNull();
  });

  it('keeps the non-member upgrade inside the current page', () => {
    const onClose = vi.fn();
    render(<VIPCardsModal isOpen={true} onClose={onClose} vipStatus="none" />);

    const link = screen.getByRole('link', { name: 'Get VIP Membership' });
    expect(link.getAttribute('href')).toMatch(/\/marketplace\?tab=membership&plan=vip-monthly$/);
    expect(link.getAttribute('target')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Close VIP Benefits' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('contains keyboard focus, closes with Escape, and restores the opener and page scroll', async () => {
    const opener = document.createElement('button');
    opener.textContent = 'Open VIP Benefits';
    document.body.appendChild(opener);
    opener.focus();
    document.body.style.overflow = 'auto';
    const onClose = vi.fn();

    const view = render(<VIPCardsModal isOpen={true} onClose={onClose} vipStatus="none" />);
    /* The first focusable is the X in the console's corner since 2026-09-23
       (Dan: every popup closes from its top right); the foot's Close plate is
       still there, further down the order. */
    const corner = screen.getByRole('button', { name: 'Close' });
    expect(corner.className).toContain('sc__close');
    expect(screen.getByRole('button', { name: 'Close VIP Benefits' })).toBeTruthy();
    const join = screen.getByRole('link', { name: 'Get VIP Membership' });

    await waitFor(() => expect(corner).toHaveFocus());
    expect(document.body.style.overflow).toBe('hidden');

    join.focus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(corner).toHaveFocus();

    corner.focus();
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(join).toHaveFocus();

    const replacementClose = vi.fn();
    view.rerender(<VIPCardsModal isOpen={true} onClose={replacementClose} vipStatus="none" />);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    expect(replacementClose).toHaveBeenCalledTimes(1);
    view.rerender(<VIPCardsModal isOpen={false} onClose={replacementClose} vipStatus="none" />);

    await waitFor(() => expect(opener).toHaveFocus());
    expect(document.body.style.overflow).toBe('auto');
    opener.remove();
  });
});
