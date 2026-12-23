# Diamond Spins: A Won Game Is Played, A Failed Game Mends Itself, No Odds On Screen (2026-12-22)

Owner rulings, 2026-12-22, verbatim: "just don't give them the option to not play, they have to play the game in order to leave the page, if the game silently fails (it has done that for me before, it needs to self heal and auto refresh)". And: "you don't need to show the odds of the game. thats internal use only." Client only: no migration, no server contract change, the fairness verifier untouched.

## 1. A won game could be left unplayed

- **Broke:** with a won game waiting, a player could leave by the setup's Spin The Wheel, Buy More and Earn Diamonds, by the back link and the tabs, by the footer, by the wheel's Daily Bonus Rewards and tabs, and by Not Now on the run summary.
- **Why:** the hold (`useLiveBonusGuard`) was armed only while the game could start that instant. It was off while the award was loading or its read had failed, with no ticket yet, when the page was blocked, refused or "saved", and the setup's exits released it on purpose (review 2026-09-22). The wheel held only a spin in flight, never a won prize.
- **Change:** one rule for all five pages, `mustPlayHold` in `src/utils/diamondSpinsHold.ts`: held while a game is owed or anything is in flight. While a page holds it prints no exit of its own (`BonusSetup held`, no back link, no tabs) and every other door is refused. The wheel holds on the server's own `pending_awards` / `pending_cards`; Play Game is the way on, and the run summary has no Not Now while a game waits.
- **Never trapped:** the one release is a game that cannot be played right now (the maintenance break, a closed game, an award the server refused, a page that refreshed itself and still cannot reach the game). The page says so plainly (`GameStanding`), lets go, and reads again by itself every 15 seconds until it can be played. The game page tells the wheel, so the wheel lets go for the same award.
- **Tests:** `tests/components/BonusSetupExits.test.tsx`, `DiamondChoiceExits.test.tsx` (all four games, real guard and router), `DiamondWheelAnsweredErrors.test.tsx` (the wheel), `tests/unit/diamondSpinsHold.test.ts`.

## 2. Failure paths that stopped and waited for the player

Each of these now mends itself: bounded backoff (1s, 2s, 4s, 8s), then one automatic refresh that lands in the same game (`useSelfHeal`; never a reload loop), then a plain "Cannot Be Reached Right Now" that lets the player go while the page keeps trying. No money request is ever repeated with a new identity.

- **A wager whose answers would not verify** (Plinko, Crash, Donkey Cross, Mines; a spin and a card pick on the wheel). Was: three sends, then "Your Round Is Saved" until the next visit. Now: the page refreshes once (a newer build replays the same saved wager against its own ticket) and after that reads the server's own receipt or open round and settles from it.
- **A Plinko release that got no answer.** Was: "Drop Confirmation Pending. Tap Again To Check The Same Drop." Now: the same request id goes again by itself.
- **A finished award whose receipt could not be read** (Plinko). Was: an error line. Now: counted, refreshed once.
- **The lobby load.** Was: an error screen with a Retry that reloaded the page. Now: reads again by itself.
- **The Diamonds entry read** (`useDiamondGamesEntry`). Was: a failure became "no entry" until the next wallet event. Now: five widening retries, then it waits for the next event.
- **The wheel:** a balance read after a prize claim ("Reload Diamond Spins To Refresh Your Balance"), a refused run close, a paid run that could not be read back and the next saved prize that could not be opened were toasts only. Each is retried by the page.
- **Tests:** `tests/unit/useSelfHeal.test.tsx`, the four `*AnsweredErrors` files, `DiamondPlinkoAwardEntry.test.tsx`, `DiamondGamesLobbyOdds.test.tsx`, `tests/unit/diamondGamesEntryLoad.test.tsx`, and the journey spec `tests/e2e/css/diamond-spins-must-play-self-heal.spec.ts`.

## 3. Odds on player pages

- **Removed:** the wheel's "25% Chance Of A Bonus Game" line; Donkey Cross's next-street chance and coin-flip percentages; the lobby's Instant Crash, Average Crash and Earliest Crash rows and sentences and "With Equal Odds"; the Lifetime Game Averages panel on all four game pages (component and its test deleted).
- **Kept:** the server's probability fields and their verification (`src/utils/wheelAward.ts`, `src/utils/wheelFairness.ts`), the fairness utilities, and every operator page.
- **Law:** `tests/diamond-spins-show-no-odds.law.test.ts`.

## 4. The 24-hour rule's notice

`UnplayedGameNotice` prints "Your Unplayed <Game> Paid 1.5x: X Chips" (or, for a game left part-way, that it was finished for the player) for each settlement the player has not seen, on the lobby and over the wheel. Its contract follows the rule's own table, `diamond_spins_unplayed_settlements` (migration 20261223021500). It is built against `UnplayedGameService`, whose server door does not exist yet: `UNPLAYED_NOTICE_DOOR` is null, so it sends nothing and shows nothing until the two functions named in that file are installed.

## 5. The doors the router never sees

- **Broke:** on a held wheel the header's Hub and Back still left. Hub replaces the whole document and Back is the browser's own step back, so neither is a router navigation and the hold never saw them.
- **Change:** `useLiveBonusGuard` now also holds the app's leave door (`holdInAppNavigation`), answering no without a prompt; `GlobalHeader` asks `mayLeaveCurrentPage()` before Back and before every leave for the hub, as the menu already did.
- **Tests:** `tests/components/LiveBonusGuard.test.tsx`; the journey spec presses Menu, Back, Hub, Profile, Wallet, Messages and Notifications on a held wheel.

## 6. Crash's start plate, and the last of the gold

- Crash's start plate read "Spin The Wheel" while it started the flight. It now reads its own label ("Start 100").
- No yellow or gold is used on smarter.poker (owner ruling 2026-12-17). On the Diamond Spins pages the gold ink of the prize bays and plates, the lobby's "Up To" and Top Prize figures, the setup's guarantee line, the wheel's queue, run and card panels, the Upgrade rim, the Big Win rays and the Crash jet's livery are now the site's light blue and brand blue. The lobby's mast is the sapphire spade instead of the golden eagle. The laurel around the lobby's diamond is the same picture recoloured to chrome. Existing approved art only; nothing was drawn.

## 7. First paint was over its budget on main

- **Broke:** the `Production Build` check refused every client change: main itself measured 320.5 kB gzipped against 320 kB (this work adds 0.15 kB).
- **Change:** `ClubArenaWelcomeModal` loads only for a player who has not accepted it yet. Its decision (`useClubArenaWelcome`) stays at boot, in its own file, the way `useCompleteProfile` already works. The entry is 319 kB; the limit was not raised.
- **Tried first and withdrawn:** deferring `ClubAnnouncementBanner` moved `titleCase` and `useIsMounted` into chunks of their own, which put the Stats Analysis tab 10 bytes over its 7 KB budget. `check:stats-budgets` caught it.
- **Guard:** the modal is removed from `entry-chunk-baseline.json`, so a static import of it fails `entry-chunk-delta.mjs`.

## Not changed, and why

- `DiamondBustPrompt`'s Not Now: it is an invitation to spend diamonds, not a won game. Removing it would force a spend.
- Closing or refreshing the browser tab cannot be prevented by any page; the server's 24-hour rule settles a game left that way.
