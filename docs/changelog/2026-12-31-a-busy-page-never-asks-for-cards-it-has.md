# A busy page never asks for cards it already has

**What happened.** In a Lightning room the page asks the engine to send the hero's cards again when a live hand shows none after 0.6 seconds. If the page itself was busy for that long right after the hand started, the overdue timer ran before the cards waiting in its queue were shown, and the room asked for cards it had already been sent. CI run 53054739212 caught it in WebKit.

**The change.** `createHeroCardRerequest` (`src/lib/heroCardCustody.ts`) confirms each ask with a second look inside the same wait, and a look whose timer ran late does not count. A page that was free asks at the same times as before (0.6, 1.2, 2, 5 and 10 seconds), and a page that is always busy still asks.

**What stops it.** Three cases in `tests/the-hero-always-holds-the-cards-they-were-dealt.law.test.ts`, and a frozen page in a real browser in `tests/live-turn/lightning-hero-cards.pw.ts`.
