# Poker Arena's own pages share the chrome card

The owner shared the Promo Chip Rules link and it drew the old static picture.

**Cause.** `src/lib/seo.ts` and `index.html` named one September file for every
page, and the prerender copied it from the shell without ever setting a page's
own image. Shared tables and tournaments had moved to the dynamic card.

**Fix.** Each public page names `/api/og/club-game?page=<key>` on the World Hub.
The prerender writes it into the HTML a chat app reads. The live SEO contract
now fetches the card of every public page, not only the landing's.
