# Send Chips and Claim Back in a Messenger chat, in every club

## What was wrong

The two buttons in a chat worked for KINGS CLUB only. The app held that club's id, and the button was drawn from a flag
World Hub sets for KINGS CLUB managers. The money doors were never the limit: `fn_club_bank_send`,
`fn_agent_wallet_send`, `fn_cashier_player_wallet_send`, the promo doors and `fn_club_wallet_claim_back` take any club
and decide for themselves who may move what.

## What changed

- `fn_messenger_chip_clubs(peer)` is new and only reads. It lists the open chip clubs in which the caller may send chips
  to that person and that person is an active member, with the cashier's own checks. No money door was changed.
- One such club: it is used, and its name is on the bar, in the form and in the receipt. Several: a chooser, which opens
  on the club the chat belongs to, then the club whose page is open, and otherwise on nothing. None: no buttons. If the
  clubs could not be read, the bar says so and offers Retry.
- Agents have the buttons too, for their own players. They send from their own wallets, and can take back one of their
  own Agent Wallet sends within the server's ten minutes, as in the Cashier.
- The form opens on the wallet that holds the chips (CLAUDE.md 10.91) and on the usual way back, so an amount and one
  tap are enough. The duplicate-send guard is unchanged.
- A refusal now says why: a closed club, a maintenance break, a club closing its books, somebody who has left, or the
  door's own sentence.

There is no chip card in a chat to claim. A send is complete when it is confirmed, and Claim Back is staff or an agent
taking chips back. So there was no card to carry over, and none was added.

## What did not change

KINGS CLUB transfers keep their older note, because a retry saved on a device is tied to it. World Hub's own Messenger
has its own copy of these buttons and is still KINGS CLUB only until it is changed there.

## Proof

`messengerChipsInEveryClub.pg.test.ts` runs production's own doors and row guards on a scratch PostgreSQL: every chip
accounted for in KINGS CLUB and in a club on its own, the same request twice, two claims at once, a send taken back from
another club, and each refusal. `scripts/ci/standalone-club-messenger-case.mjs` is the certificate's case.
