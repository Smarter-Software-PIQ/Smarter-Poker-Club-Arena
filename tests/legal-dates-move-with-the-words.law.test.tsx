/**
 * LAW: a legal document's date moves with its words.
 *
 * 2026-09-29, found while walking the app for store review: the Terms page
 * and the in-app acceptance modal both said January 2026, three weeks after
 * the chip wording in both changed (2026-09-08), and the Privacy Policy said
 * January 29 after a "Third-Party Services" section was added (2026-09-08)
 * and Sentry was taken out of it (2026-09-16). A date on a legal document
 * that does not move with the text is a false statement, and nothing noticed.
 *
 * Each document's RENDERED words (so a Prettier re-wrap is not a change) are
 * fingerprinted here beside the date they carry. Change the words and this
 * fails until the date in src/components/legal/legalDates.ts is moved to the
 * day the change ships and the fingerprint below is re-recorded, in the same
 * commit. Wording is Dan's (CLAUDE.md 10.9); the date is just the truth
 * about when it last changed.
 *
 * 2026-12-29: this law also tied TERMS_REVISION, which puts the Terms screen
 * in front of every player, to all of those words. The Terms print the promo
 * rules, so eleven promo edits in seven days stopped every player eleven
 * times. The revision now moves with the Terms themselves; a promo edit moves
 * the dates only.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { ReactElement } from 'react';
import { cleanup, render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import TermsOfServicePage from '../src/pages/legal/TermsOfServicePage';
import PrivacyPolicyPage from '../src/pages/legal/PrivacyPolicyPage';
import PromotionsPage from '../src/pages/legal/PromotionsPage';
import TOSAcceptanceModal from '../src/components/legal/TOSAcceptanceModal';
import {
  PRIVACY_LAST_UPDATED,
  PROMOTIONS_LAST_UPDATED,
  TERMS_ASKED_SINCE,
  TERMS_LAST_UPDATED,
  TERMS_REVISION,
  coversPublishedTerms,
} from '../src/components/legal/legalDates';
import { PROMO_PLAY_THROUGH_TERMS } from '../src/components/legal/promoPlayThroughTerms';

/** Re-record in the same commit as the words, with the date they shipped. */
const RECORDED = {
  terms: { date: 'December 30, 2026', words: '3bb1f83b4221bb23' },
  acceptanceModal: { date: 'December 30, 2026', words: 'ba14c299cd10444e' },
  privacy: { date: 'December 3, 2026', words: '9ab394f8f51a6b40' },
  promotions: { date: 'December 30, 2026', words: '182d98b8f39c741a' },
};

/**
 * Every time players were stopped to accept the Terms, newest last: the revision that asked, and
 * the words of the page and the modal with the promo rules taken out. Add a line only when those
 * words change, with a later-dated TERMS_REVISION and TERMS_ASKED_SINCE set to its date.
 */
const ASKED = [
  {
    since: '2026-12-23',
    revision: '2027-01-02-2235ec105d11709c',
    askedOn: '2026-12-23',
    page: 'a2f4133a3ab35093',
    modal: 'c0f1989789f11d69',
  },
];
/** Players are not stopped twice within this many days: hold the edit, or ship the two together. */
const DAYS_BETWEEN_ASKS = 30;

function fingerprint(ui: ReactElement, selector: string, date: string, without = ''): string {
  const { container } = render(<MemoryRouter>{ui}</MemoryRouter>);
  const nodes = [...container.querySelectorAll(selector)];
  if (nodes.length === 0) throw new Error(`nothing matched ${selector}`);
  const all = nodes.map((n) => n.textContent || '').join(' ');
  if (without && all.split(without).length !== 2) throw new Error('promo rules not printed once');
  const text = (without ? all.replace(without, () => '') : all)
    .split(date)
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
  return createHash('sha256').update(text).digest('hex').slice(0, 16);
}

const HOW =
  'The words changed and the date did not (or the other way round). Move the date in ' +
  'src/components/legal/legalDates.ts to the day this ships, then re-record RECORDED ' +
  'in this file - both in the same commit.';

describe('legal dates move with the words', () => {
  afterEach(() => cleanup());

  it('the Terms of Service page', () => {
    const words = fingerprint(<TermsOfServicePage />, 'article section', TERMS_LAST_UPDATED);
    expect({ date: TERMS_LAST_UPDATED, words }, HOW).toEqual(RECORDED.terms);
  });

  it('players are asked again when the Terms change, and never for a promo rule', () => {
    const page = fingerprint(
      <TermsOfServicePage />,
      'article section',
      TERMS_LAST_UPDATED,
      PROMO_PLAY_THROUGH_TERMS
    );
    cleanup();
    const modal = fingerprint(
      <TOSAcceptanceModal onAccept={async () => undefined} />,
      '.tosc__terms',
      TERMS_LAST_UPDATED,
      PROMO_PLAY_THROUGH_TERMS
    );
    const { askedOn, ...last } = ASKED.at(-1)!;
    expect(
      { since: TERMS_ASKED_SINCE, revision: TERMS_REVISION, page, modal },
      'Every player is stopped to accept a new TERMS_REVISION. If only promo rules changed, leave ' +
        'TERMS_REVISION and TERMS_ASKED_SINCE alone. If the Terms themselves changed, see ASKED.'
    ).toEqual(last);
    expect(Number.isFinite(Date.parse(askedOn))).toBe(true);
  });

  it('players are not stopped at the Terms again within a month', () => {
    ASKED.slice(1).forEach((ask, i) => {
      const days = (Date.parse(ask.askedOn) - Date.parse(ASKED[i].askedOn)) / 86_400_000;
      expect(days, ask.askedOn).toBeGreaterThanOrEqual(DAYS_BETWEEN_ASKS);
      expect(ask.since).toBe(ask.revision.slice(0, 10));
      expect(ask.since > ASKED[i].revision.slice(0, 10)).toBe(true);
    });
  });

  it('a player who accepted since the last ask is let in, and an older acceptance is asked', () => {
    // Every revision published December 23 to 29, 2026. Only the promo rules differ between them.
    for (const accepted of [
      '2026-12-23-18f2aacce0a36ac0',
      '2026-12-24-8dec828dc0465029',
      '2026-12-25-b78e4875a8dde5a0',
      '2026-12-26-c88157f0fe748ea6',
      '2026-12-27-933ec00bf051248d',
      '2026-12-28-c47fc49f60793053',
      '2026-12-29-ca4c1f3f27a805e6',
      '2026-12-30-32230ede92f20add',
      '2026-12-31-e4384b1d0f6d5a65',
      '2027-01-01-f0c8d82ff7328c13',
      '2027-01-02-2235ec105d11709c',
    ])
      expect(coversPublishedTerms(accepted), accepted).toBe(accepted >= TERMS_ASKED_SINCE);
    expect(coversPublishedTerms(TERMS_REVISION)).toBe(true);
    expect(coversPublishedTerms('2026-11-16-87a8e57589a09136')).toBe(false);
  });

  it('the acceptance modal, which summarises the Terms and carries their date', () => {
    const words = fingerprint(
      <TOSAcceptanceModal onAccept={async () => undefined} />,
      '.tosc__terms',
      TERMS_LAST_UPDATED
    );
    expect({ date: TERMS_LAST_UPDATED, words }, HOW).toEqual(RECORDED.acceptanceModal);
  });

  it('the client ships exactly one revision, the one it sends', () => {
    // World Hub's player check (playerCheck.mjs) reads it from the published script and alarms on two.
    const source = readFileSync('src/components/legal/legalDates.ts', 'utf8');
    expect(source.match(/['"`]\d{4}-\d{2}-\d{2}-[0-9a-f]{16}['"`]/g)).toEqual([
      `'${TERMS_REVISION}'`,
    ]);
  });

  it('the Privacy Policy page', () => {
    const words = fingerprint(<PrivacyPolicyPage />, 'article section', PRIVACY_LAST_UPDATED);
    expect({ date: PRIVACY_LAST_UPDATED, words }, HOW).toEqual(RECORDED.privacy);
  });

  it('the Promotion Rules page', () => {
    const words = fingerprint(<PromotionsPage />, 'article section', PROMOTIONS_LAST_UPDATED);
    expect({ date: PROMOTIONS_LAST_UPDATED, words }, HOW).toEqual(RECORDED.promotions);
  });
});
