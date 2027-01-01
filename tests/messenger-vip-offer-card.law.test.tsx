/**
 * LAW: the $1 VIP nudge is a card with a sign-up button in the dock (Dan, 2026-12-31).
 * World Hub sends it (vipSignupNudge.mjs) and draws the same card on its Messenger page.
 */
import { readFileSync } from 'node:fs';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import VipOfferCard from '../src/components/messenger/dock/VipOfferCard';
import { isVipOfferMessage } from '../src/components/messenger/dock/vipOfferMessage';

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

  it('is drawn only for the nudge, and never for a removed message', () => {
    const media_metadata = { welcome_kind: 'vip_signup_20m' };
    expect(isVipOfferMessage({ media_metadata })).toBe(true);
    expect(isVipOfferMessage({ media_metadata, is_deleted: true })).toBe(false);
    expect(isVipOfferMessage({ media_metadata: { welcome_kind: 'downline' } })).toBe(false);
    expect(isVipOfferMessage({ content: 'Join VIP For $1' })).toBe(false);
  });

  it('is wired into the chat window', () => {
    const chat = readFileSync('src/components/messenger/dock/MessengerChat.jsx', 'utf8');
    expect(chat).toMatch(/isVipOfferMessage\(message\) \? \(\s*<VipOfferCard \/>/);
  });
});
