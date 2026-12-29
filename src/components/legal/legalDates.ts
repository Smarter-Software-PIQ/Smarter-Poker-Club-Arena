/**
 * When each legal document's WORDS last changed - the one place that says so.
 *
 * 2026-09-29: the Terms page and the in-app acceptance modal both still said
 * January 2026 after the chip wording changed on 2026-09-08, and the Privacy
 * Policy said January 29 after a whole "Third-Party Services" section was
 * added on 2026-09-08 and Sentry was removed from it on 2026-09-16. A date on
 * a legal document that does not move with the text is a false statement.
 *
 * Change a date here in the same commit as the words it covers.
 * tests/legal-dates-move-with-the-words.law.test.tsx fingerprints each
 * document's rendered text and fails when the words move and the date does
 * not.
 */

/** The Terms of Service page and the acceptance modal that summarises them. */
export const TERMS_LAST_UPDATED = 'December 29, 2026';

/**
 * The Terms revision a player accepts, recorded by the acceptance endpoint. Its date only puts
 * revisions in order (coversPublishedTerms), so a new one is dated later than this one. The date
 * players read is the one above.
 *
 * A NEW REVISION PUTS THE TERMS SCREEN IN FRONT OF EVERY PLAYER. Move it only when the Terms
 * themselves change, never for the promo rules printed inside them (promoPlayThroughTerms.ts):
 * eleven promo edits between December 23 and 29, 2026 each moved it, and players were stopped at
 * the Terms again and again. The promo rules have their own page and date (/legal/promotions).
 * tests/legal-dates-move-with-the-words.law.test.tsx holds this.
 */
export const TERMS_REVISION = '2027-01-02-2235ec105d11709c';

/**
 * The first revision holding the Terms in force today, promo rules aside. Whoever accepted it, or
 * any later one, has accepted these Terms and is not asked again. When the Terms themselves
 * change, set this to the new TERMS_REVISION.
 */
export const TERMS_ASKED_SINCE = '2026-12-23-18f2aacce0a36ac0';

const REVISION_FORM = /^(\d{4}-\d{2}-\d{2})-[0-9a-f]{16}$/;

/**
 * Whether an acceptance on file still opens the door: the revision that first
 * held today's Terms, or one dated later.
 *
 * 2026-12-24: the December 24 terms were published, accepted by players, then
 * rolled back. Matching only the exact revision would have asked those players
 * for the older terms, which the database rightly refuses to put over a newer
 * acceptance, so they could never have got in. Agreeing to newer terms is never
 * a reason to be locked out by an older client.
 */
export function coversPublishedTerms(accepted: string | null | undefined): boolean {
  if (!accepted) return false;
  if (accepted === TERMS_ASKED_SINCE) return true;
  const held = REVISION_FORM.exec(accepted)?.[1];
  const since = REVISION_FORM.exec(TERMS_ASKED_SINCE)?.[1];
  return Boolean(held && since && held > since);
}

/** The Privacy Policy page. */
export const PRIVACY_LAST_UPDATED = 'December 3, 2026';

/** The Promotion Rules page (/legal/promotions). */
export const PROMOTIONS_LAST_UPDATED = 'December 29, 2026';
