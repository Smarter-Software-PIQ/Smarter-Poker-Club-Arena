# Players accept the Terms once

Players were stopped at "Terms Of Service" again and again. Nothing was failing to save. The Terms
page prints the promo rules word for word, and a test tied the revision players accept to every word
on the page. Eleven promo edits went live between December 23 and 29, so there were eleven new
revisions and eleven stops. Of 347 real accounts that accepted in that week, 181 were older than the
revision they last accepted. The Terms themselves did not change after December 23.

- `TERMS_REVISION` no longer moves for a promo edit. It moves when the Terms themselves change.
- `TERMS_ASKED_SINCE` is the date of the first revision with today's Terms. An acceptance of it or
  of any later one counts, so nobody who accepted since December 23 is asked again. Older acceptances are
  asked once, as before.
- `tests/legal-dates-move-with-the-words.law.test.tsx` fails when a promo edit moves the revision,
  when the Terms change and it does not, and when two asks are less than 30 days apart.

No wording, screen or database change. The page and the promo rules keep their own dates.
