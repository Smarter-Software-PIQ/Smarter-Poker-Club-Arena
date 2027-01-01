# Up Next and Start Here wear chrome, and Start Here has no stacked boxes

January 1, 2027. Client only (`src/`). No migration, no engine change, nothing waits for a cutover. What
either surface does is unchanged: the selection, the reads, the preference key and the "offers, never
moves the player" law are the ones shipped on December 31.

## What a player saw

1. **Up Next under the tournament result card** was two lines of underlined blue link text on a bare dark
   strip, under a painted chrome card.
2. **Start Here in the tournament lobby** ended in a block of boxes: Register Free and Register Paid side
   by side, then a full-width Not Now box under them. The owner, December 31: "I HATE STACKED BOXES LIKE
   THIS".

## Root cause: each one copied the wrong model

- **Up Next copied the Earn Diamonds line.** `UpNextEvents.css` opened with "in the same ink and type as the
  card's other offer line (lobby/EasyTaskOffer.css). No frame, no fill, no art of its own", and its rules
  were that sheet's rules: `background: transparent`, `color: #75caff`, `text-decoration: underline`. That
  line is a one-sentence aside inside other popups. Up Next is the result card's next step, a list of
  events a player enters, and the model for that already sat under the same card: the HUD recap's thin
  chrome case (`session/HudSessionRecap.css`), and the arena workspace's chrome ledger rows. "No art of its
  own" was read as "no chrome at all".
- **Start Here copied a form's action bar.** It was built as an `arena-case` of rows followed by one
  `arena-switch arena-ops-keys` block holding every action, which is how a Club Operations case ends
  (Refresh, Export, Cancel under a form). In `arena-ops-keys` each key takes half the width and wraps, so
  three keys became two boxes over one full-width box. The keys also named their row from a distance
  ("Register Free", "Register Paid") because they were not in it. A list of events is not a form: its
  action belongs to the row it acts on, and leaving the strip is a close key, not a third choice.

## What changed

- **Up Next** (`src/components/tournament/UpNextEvents.tsx`, `.css`): a thin chrome case lined up with the
  card's chrome edge (the painted card keeps a 4% clear margin inside its image), an "Up Next" section
  title over a hairline, and each event as a chrome ledger row: name, "Buy-In 35.00 · Starts In 12 Min",
  and a chrome key with a chevron at the row's end. The whole row is the button (58px). The soonest event's
  key is lit, the other stays steel. All rims are existing art: `arena-chrome-v1/chrome-case.webp`,
  `chrome-stat.webp`, `chrome-active.webp` and `lobby/console-art/chrome-row.webp`, with the workspace's
  own glass values and inks. No new art, no new colour, no anchor, no underline.
- **Start Here** (`src/pages/tournament/TournamentStartHere.tsx`, new `TournamentStartHere.css`, layout
  only): each event row carries one Register key at its right end (an `arena-switch arena-ops-keys` key,
  the first one offered lit with `arena-ops-primary`); the key is a sibling of the row's link, so the rest
  of the row still opens the event page. Not Now is a square close key in the header corner, labelled
  "Dismiss Start Here", its X drawn across the key's face. The price and the start time are two
  unbreakable parts: one line on a wide row, price over time on a phone, so a clock is never split from its
  AM or PM beside the key.

## Pinned by

- `tests/up-next-and-start-here-wear-chrome.law.test.tsx` (`docs/laws.d/up-next-and-start-here-wear-chrome.md`):
  Up Next has no anchor, no underline and no transparent row, and paints the chrome case, row and key art;
  Start Here has at most one key per row, none inside a link, one close key in the header, no Not Now and
  no block of keys after the list.
- `tests/unit/tournamentStartHere.test.tsx` (updated for the new controls).
- `tests/a-prompt-offers-and-never-moves-the-player.law.test.tsx` (unchanged, green).

## Proof

Before and after at 375px and 1280px for both surfaces, rendered with the smarter-design page harness (the
lobby) and a throwaway result-card fixture (the card). The images are not committed.

## Not changed

- The Earn Diamonds line under the same card still uses its link style; it is another lane's surface.
- The result card's painted Total Payout figure is printed in green (`ChipStackReport.css`,
  `.chip-report__amount`), which the owner's December 31 "no green" rule covers. It is the card's own
  figure on every session result and was left for a change of its own.
