# An invite popup opens where the player is, and shares with your line

Dan: "invite links for sit n go's and spins is not working, it just silently
fails" and "it makes the page blurry, instead of a solid pop up to share and
invite, it should also be a 'share with player' where you can share with a
upline or downline".

## Causes

1. **Blur, no popup.** `metallic-popups.css` gives every class ending in
   `-dialog` `position: relative`. That outranks the browser's own
   `dialog:modal { position: fixed }`, and in the top layer it computes to
   absolute. On a scrolled lobby the popup was placed at the top of the page,
   while its backdrop blurred the screen. Measured in Chromium and WebKit from
   scroll position 1725: the browser jumped the page to 0 to reach it. It
   applied to every native dialog with such a class, not only this one.
2. **A tap on a Sit N Go's Invite missed it.** The button is printed in the
   heading row and the body row is drawn over it, so the row took the tap and
   opened the game card instead.
3. **The popup's sentences ran off its edge.** It was mounted inside the lobby
   row and inherited the row's nowrap italics.

## Changes

- A modal `<dialog>` stays fixed to the screen. The body row of a Sit N Go lets
  the tap through to Invite. The popup mounts on the body. Its backdrop dims and
  no longer blurs.
- The popup can share the game as it is, by link or Share With Player, with
  nothing bought and no seat held. Holding a seat works as before.
- **Share With Player** lists the sender's upline and downline in the club they
  are inside, then friends and clubmates, with My Upline and My Downline filters
  and search. It is offered before a hold, on a held Spin or Heads Up, and on a
  held Sit N Go. Downline is the reader Ranking's "Mine Only" uses; upline is
  the agent on the sender's own membership, or the club owner when there is
  none. Sending is the existing `fn_send_game_invite`, which still decides who
  may be invited. No database change.
- An owner's downline is a whole club (817 in Kings Club), so profiles are read
  100 at a time and the list shows 60 with a count; search reaches the rest.

Pinned by `tests/an-invite-popup-opens-where-the-player-is.law.test.ts`,
`tests/unit/TableInviteService.test.ts`,
`tests/unit/OnlineFriendInvitePicker.test.tsx` and a browser case in
`tests/browser/table-invite-flows.spec.ts`.

Found on the way: the law that keeps the popup chassis from sizing the shared
Modal read only every second CSS rule, so it had missed the chassis sizing the
Modal's close button. The law now reads every rule, and that size lives in
`Modal.css` with the same values, and the Diamond Bust prompt names its own card
in the rule that scrolls it.
