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
export const TERMS_LAST_UPDATED = 'December 26, 2026';

/**
 * Exact rendered Terms revision acknowledged by the canonical acceptance endpoint. Its date only
 * puts revisions in order (coversPublishedTerms), so it is later than the one before it, which
 * was stamped December 27 on December 26. The date players read is the one above.
 */
export const TERMS_REVISION = '2026-12-28-c47fc49f60793053';

const REVISION_FORM = /^(\d{4}-\d{2}-\d{2})-[0-9a-f]{16}$/;

/**
 * Whether an acceptance on file still opens the door: the revision this client
 * shows, or one dated later.
 *
 * 2026-12-24: the December 24 terms were published, accepted by players, then
 * rolled back. Matching only the exact revision would have asked those players
 * for the older terms, which the database rightly refuses to put over a newer
 * acceptance, so they could never have got in. Agreeing to newer terms is never
 * a reason to be locked out by an older client.
 */
export function coversPublishedTerms(accepted: string | null | undefined): boolean {
  if (!accepted) return false;
  if (accepted === TERMS_REVISION) return true;
  const held = REVISION_FORM.exec(accepted)?.[1];
  const shown = REVISION_FORM.exec(TERMS_REVISION)?.[1];
  return Boolean(held && shown && held > shown);
}

/** The Privacy Policy page. */
export const PRIVACY_LAST_UPDATED = 'December 3, 2026';

/** The Promotion Rules page (/legal/promotions). */
export const PROMOTIONS_LAST_UPDATED = 'December 26, 2026';
