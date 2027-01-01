# Players are shown the avatar creator

One to five players a week made an avatar. A player without VIP who pressed
Create read "Check Your Membership In Profile" with no picture and no button.

- The gallery shows three real results of the creator to a player without VIP.
  Three of the six screens that open it cannot say VIP is not known yet, so it
  asks `useVIPStatus` itself: an unknown answer shows nothing, and a member is
  never sold what they have.
- A refused player sees the same examples and the shared Go VIP panel
  (`MemberLock`). It closes the dialog first, which would have covered the page.
- The example photo is of an invented person. Never use a player's picture.

Test: `tests/unit/AvatarExamples.test.tsx`.
