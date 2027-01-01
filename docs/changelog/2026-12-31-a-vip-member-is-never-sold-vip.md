# A VIP member is never sold VIP

Dan: "JOEMAMA HAS VIP, AND IT STILL BROUGHT HIM TO THE SIGN UP FOR VIP PAGE." A
sweep of every place Club Arena offers VIP, and of the avatar gallery, found:

- **A purchase did not reach an open table.** The World Hub announces it on a
  channel only the menu listened to. One listener now raises
  `ENTITLEMENTS_CHANGED`, which every VIP reader answers, and VIP is read again on
  return to the tab.
- **"Could not tell" was read as "not a member"** by the VIP page (it also offered
  live Diamond purchases), three of the six screens that open the avatar gallery,
  the menu row and the table HUD key. The gallery now asks for itself and takes no
  VIP prop, so a caller cannot be wrong.
- **The profile kept an old "Not VIP"** after a purchase elsewhere, and the stats
  lock stayed until a reload. Both follow the purchase.
- **The table gallery counted the free week as membership**, opening portraits
  whose save was then refused.
- **The worn avatar was never ticked** after a reload: the catalog and the profile
  spell the same portrait differently.
- **A deleted portrait could come back** in Mine from the last-worn record.

Pinned by `tests/a-vip-member-is-never-sold-vip.law.test.tsx`,
`tests/unit/AvatarExamples.test.tsx` and `tests/unit/avatarOwnershipUnlocks.test.ts`.
