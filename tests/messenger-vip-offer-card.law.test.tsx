/**
 * LAW: the $1 VIP nudge is a card with a sign-up button in the dock (Dan, 2026-12-31).
 * World Hub sends it (vipSignupNudge.mjs) and draws the same card on its Messenger page.
 */
import { readFileSync } from 'node:fs';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import VipOfferCard from '../src/components/messenger/dock/VipOfferCard';
import {
  isVipOfferMessage,
  vipOfferEntryForMessage,
} from '../src/components/messenger/dock/vipOfferMessage';

describe('the $1 VIP offer in the Messenger dock', () => {
  it('links its button to the sign-up page and names every reward and the next charge', () => {
    const { container } = render(<VipOfferCard />);
    expect(screen.getByRole('link', { name: /Join VIP For \u2060?\$1/ }).getAttribute('href')).toBe(
      'https://smarter.poker/hub/vip-membership/monthly?entry=vip_nudge_message&next=%2Fhub%2Fclub-arena'
    );
    for (const words of ['25', 'Chips', '500', 'Diamonds', 'Month Of VIP'])
      expect(container.textContent).toContain(words);
    // Club Arena strips dollar signs; the VIP price exception keeps these.
    expect(container.textContent).toMatch(/Join VIP For \u2060?\$1/);
    expect(container.textContent).toMatch(/Charged \u2060?\$20\. Every \u2060?\$20 Charge/);
  });

  it('attributes 20m nudge, 48h follow-up nudge, and abandoned-checkout recovery messages to their entry channels', () => {
    expect(vipOfferEntryForMessage()).toBe('vip_nudge_message');
    expect(vipOfferEntryForMessage({ media_metadata: { welcome_kind: 'vip_signup_20m' } })).toBe(
      'vip_nudge_message'
    );
    expect(vipOfferEntryForMessage({ media_metadata: { welcome_kind: 'vip_signup_48h' } })).toBe(
      'vip_nudge_48h_message'
    );
    expect(
      vipOfferEntryForMessage({ media_metadata: { welcome_kind: 'vip_checkout_abandoned' } })
    ).toBe('vip_checkout_recovery');

    const nudge48 = render(
      <VipOfferCard message={{ media_metadata: { welcome_kind: 'vip_signup_48h' } }} />
    );
    expect(nudge48.container.querySelector('a')?.getAttribute('href')).toBe(
      'https://smarter.poker/hub/vip-membership/monthly?entry=vip_nudge_48h_message&next=%2Fhub%2Fclub-arena'
    );
    nudge48.unmount();

    const recovery = render(
      <VipOfferCard message={{ media_metadata: { welcome_kind: 'vip_checkout_abandoned' } }} />
    );
    expect(recovery.container.querySelector('a')?.getAttribute('href')).toBe(
      'https://smarter.poker/hub/vip-membership/monthly?entry=vip_checkout_recovery&next=%2Fhub%2Fclub-arena'
    );
    recovery.unmount();
  });

  it('is drawn only for the VIP offer nudges and recovery, and never for a removed message', () => {
    for (const welcome_kind of ['vip_signup_20m', 'vip_signup_48h', 'vip_checkout_abandoned']) {
      expect(isVipOfferMessage({ media_metadata: { welcome_kind } })).toBe(true);
      expect(isVipOfferMessage({ metadata: { welcome_kind } })).toBe(true);
      expect(isVipOfferMessage({ media_metadata: { welcome_kind }, is_deleted: true })).toBe(false);
    }
    expect(isVipOfferMessage({ media_metadata: { welcome_kind: 'downline' } })).toBe(false);
    expect(isVipOfferMessage({ content: 'Join VIP For $1' })).toBe(false);
  });

  it('is wired into the chat window with message attribution', () => {
    const chat = readFileSync('src/components/messenger/dock/MessengerChat.jsx', 'utf8');
    expect(chat).toMatch(
      /isVipOfferMessage\(message\) \? \(\s*<VipOfferCard message=\{message\} \/>/
    );
  });
});
