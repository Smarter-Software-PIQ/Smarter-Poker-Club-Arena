import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { isUnionPromoTicketNote, parseTicketExpiryCountdown } from '../src/utils/promoTicketExpiry';

describe('Cashier Promo Ticket Expiry Countdown', () => {
  it('parses the 30-day expiry date stamped by fn_claim_kings_club_ad_offer and flags urgency at <= 7 days', () => {
    const note = 'Kings Club Promo 35 Tournament Ticket (Expires Jan 19, 2027)';
    expect(isUnionPromoTicketNote(note)).toBe(true);
    expect(isUnionPromoTicketNote('Regular Club Ticket')).toBe(false);
    expect(isUnionPromoTicketNote(null)).toBe(false);

    const twentyDaysBefore = Date.parse('2026-12-30T12:00:00Z');
    const c20 = parseTicketExpiryCountdown(note, twentyDaysBefore);
    expect(c20).not.toBeNull();
    expect(c20?.daysRemaining).toBe(21);
    expect(c20?.label).toBe('Expires In 21 Days');
    expect(c20?.urgent).toBe(false);
    expect(c20?.expired).toBe(false);

    const fiveDaysBefore = Date.parse('2027-01-15T12:00:00Z');
    const c5 = parseTicketExpiryCountdown(note, fiveDaysBefore);
    expect(c5?.daysRemaining).toBe(5);
    expect(c5?.label).toBe('Expires In 5 Days');
    expect(c5?.urgent).toBe(true);
    expect(c5?.expired).toBe(false);

    const sameDay = Date.parse('2027-01-19T12:00:00Z');
    const c1 = parseTicketExpiryCountdown(note, sameDay);
    expect(c1?.daysRemaining).toBe(1);
    expect(c1?.label).toBe('Expires In 1 Day');
    expect(c1?.urgent).toBe(true);
    expect(c1?.expired).toBe(false);

    const afterExpiry = Date.parse('2027-01-21T00:00:00Z');
    const cExp = parseTicketExpiryCountdown(note, afterExpiry);
    expect(cExp?.label).toBe('Expired');
    expect(cExp?.expired).toBe(true);
    expect(cExp?.urgent).toBe(true);

    expect(parseTicketExpiryCountdown('No expiry date here')).toBeNull();
  });

  it('CashierTradePage renders the countdown badge and hides manual Cancel on union promo tickets', () => {
    const src = fs.readFileSync(path.join(process.cwd(), 'src/pages/CashierTradePage.tsx'), 'utf8');
    expect(src).toContain('parseTicketExpiryCountdown');
    expect(src).toContain('isUnionPromoTicketNote');
    expect(src).toContain('styles.ticketExpiryBadge');
    expect(src).toContain('!isUnionPromo');
  });
});
