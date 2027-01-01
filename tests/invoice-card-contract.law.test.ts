import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  awaitingIssuer,
  canMarkPaid,
  confirmLabel,
  formatChips,
  headline,
  invoiceCopySummary,
  invoicePromoOffsetSummary,
  invoiceStatus,
  remainingOf,
  viewerHeadline,
  weeklyInvoiceCalculation,
} from '../src/components/messenger/dock/invoiceDisplay.mjs';
import { formatPromoGrantSourceLabel } from '../src/lib/promoGrantLabels';

describe('Cross-client invoice card contract (Club Arena Dock <-> fn_messenger_invoice_row)', () => {
  it('handles union-owes-club direction, promo credit offset, and carryover display cleanly', () => {
    const kingsRow = {
      id: 'eddbe869-827f-41d9-9a86-6114a73841c6',
      number: 'MIDWAY-2026-000076',
      kind: 'union',
      status: 'unpaid',
      payer_name: 'Midway Union',
      payee_name: 'KINGS CLUB',
      issuer_name: 'Midway Union',
      viewer_side: 'payee',
      owed: 1854.38,
      paid: 0,
      remaining: 1854.38,
      // The club is owed this money and still cannot mark it: the union issued it.
      can_mark_paid: false,
      can_carry: false,
      nothing_owed: false,
      calculation: {
        issued_amount: 1854.38,
        weekly_collection: {
          version: 1,
          player_win_loss: -5643.22,
          rakeback_credit: 2394.06,
          union_promo_credit: 5103.54,
          promo_credit_carried: 0,
          prior_advance_to_union: 0,
          net_before_advances: -1854.38,
          net_after_advances: -1854.38,
        },
      },
    };

    expect(headline(kingsRow)).toBe('Midway Union Owes KINGS CLUB');
    expect(viewerHeadline(kingsRow)).toBe("You're Owed 1,854.38 Chips");
    expect(invoiceStatus(kingsRow)).toEqual({ label: 'Unpaid', tone: 'open' });
    expect(canMarkPaid(kingsRow)).toBe(false);
    expect(awaitingIssuer(kingsRow)).toBe(true);
    expect(confirmLabel({ ...kingsRow, can_mark_paid: true })).toBe(
      'Confirm 1,854.38 Chips Paid To KINGS CLUB'
    );
    expect(remainingOf(kingsRow)).toBe(1854.38);
    expect(invoicePromoOffsetSummary(kingsRow)).toEqual({
      promoCredit: 5103.54,
      promoCarried: 0,
    });
    expect(invoiceCopySummary(kingsRow)).toBe(
      'MIDWAY-2026-000076 · Midway Union Owes KINGS CLUB · 1,854.38 Chips'
    );
    const calc = weeklyInvoiceCalculation(kingsRow);
    expect(calc?.some((l) => l.label === 'Union Promo Credit' && l.amount === 5103.54)).toBe(true);
  });

  it('a club sees every number the union stored, and nothing invented for one it did not', () => {
    const collection = {
      version: 1,
      player_win_loss: -5643.22,
      rakeback_credit: 2394.06,
      promo_cash: 3576.11,
      promo_event: 1434.09,
      promo_fees: 93.34,
      union_promo_credit: 5103.54,
      net_before_advances: -1854.38,
      prior_advance_to_union: 0,
      net_after_advances: -1854.38,
    };
    const labels = (calculation: object) =>
      weeklyInvoiceCalculation({ kind: 'union', owed: 1854.38, calculation })?.map(
        (l: { label: string }) => l.label
      );
    const full = labels({
      weekly_collection: collection,
      weekly_player_results: {
        cash_net_loss: 4714.67,
        tournament_net_loss: 928.55,
        eco_charge: 803.73,
      },
      weekly_rake: { rake_generated: 2660.08, union_fee_kept: 266.02 },
      eco_components: [
        { activity: 'cash', amount: -667.15 },
        { activity: 'tournament', amount: -136.58 },
      ],
    });
    for (const label of [
      'Cash Game Players Lost',
      'Tournament Players Lost',
      'Rake Generated',
      'Union Fee Kept',
      'Promo Lost In Cash Games',
      'Promo Lost In Tournaments',
      'Promo Used On Tournament Fees',
      'ECO On Cash Games',
      'ECO On Tournaments',
      'ECO Charge To Club (Excluded From Amount Due)',
    ])
      expect(full).toContain(label);
    const older = labels({ weekly_collection: collection });
    expect(older).not.toContain('Rake Generated');
    expect(older?.some((label: string) => label.startsWith('ECO'))).toBe(false);
  });

  it('handles carried-over balance, cancelled historical invoices, and zero-balance square invoices', () => {
    const cancelledRow = {
      id: '00000000-0000-4000-8000-000000000073',
      status: 'cancelled',
      payer_name: 'KINGS CLUB',
      payee_name: 'Midway Union',
      owed: 3249.16,
      remaining: 0,
      can_mark_paid: false,
    };
    expect(invoiceStatus(cancelledRow)).toEqual({ label: 'Cancelled', tone: 'muted' });
    expect(canMarkPaid(cancelledRow)).toBe(false);
    expect(viewerHeadline(cancelledRow)).toBeNull();

    const carriedRow = {
      calculation: {
        weekly_collection: {
          version: 1,
          union_promo_credit: 100.0,
          promo_credit_carried: 42.5,
        },
      },
    };
    expect(invoicePromoOffsetSummary(carriedRow)).toEqual({
      promoCredit: 100,
      promoCarried: 42.5,
    });
    expect(formatChips(42.5)).toBe('42.50 Chips');
  });

  it('DockInvoiceCard renders promo credit offsets on the card face', () => {
    const src = readFileSync(
      resolve(__dirname, '../src/components/messenger/dock/DockInvoiceCard.jsx'),
      'utf8'
    );
    expect(src).toContain('invoicePromoOffsetSummary');
    expect(src).toContain('invoiceCopySummary');
    expect(src).toContain('data-invoice-promo-offsets');
    expect(src).toContain('data-invoice-action="copy-summary"');
    expect(src).toContain('Promo Credit:');
    expect(src).toContain('Carried Over:');
    expect(src).toContain('Copy Summary');
  });

  it('tags Kings Club weekly and referral rakeback promo grants distinctly', () => {
    expect(formatPromoGrantSourceLabel('club_promo', 'weekly_rakeback:abc')).toBe(
      'Weekly Rakeback'
    );
    expect(formatPromoGrantSourceLabel('club_promo', 'referral_rakeback:def')).toBe(
      'Referral Rakeback'
    );
    expect(formatPromoGrantSourceLabel('club_promo', 'promo:123')).toBe('Club Promo');
  });
});
