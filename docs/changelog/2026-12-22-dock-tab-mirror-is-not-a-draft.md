# 2026-12-22: a draft another tab is typing is not this tab's draft

## What a player saw

A stray letter, usually the first letter of the message just sent, appeared in the messenger composer as a draft. Deleting it did not help: it came back.

## Cause

World Hub and the Club Arena floating dock are one origin and keep unsent drafts in the same browser record, so each open tab can show what another is typing. `acceptLocal` in `messengerContinuity.mjs` copied the other tab's record together with its "unsaved" flag. A tab that only watched therefore took the first letter as its own typing, refused every later letter as a clash, kept the letter after the send cleared the draft, and wrote it back to the browser.

World Hub fixed its copies on 2026-12-21 (`MSGR-TAB-MIRROR-IS-NOT-A-DRAFT-1`). Club Arena has its own copy of the file and nothing compared the two, so an open Club Arena tab could still bring the letter back on both sites.

## Fix

- World Hub's fix is ported: text seen from another tab is held as that tab's, followed letter by letter, cleared with it, and never stored, saved or treated as a clash. Typing on after a clash chooses this tab's text.
- Three gaps found while porting, still present in World Hub's copy:
  - every write by another tab (its scrolling too) and every re-read counted as an edit of the draft, so a message sent in that moment came back whole as an unsaved draft and was saved to the account;
  - a letter another tab typed while a send was on its way became this tab's own draft;
  - a tab opened in the middle of the typing loaded the first letter as its own.
- Three World Hub dock fixes that never arrived here: a save made on leaving survives the tab closing (`keepalive`); reading an invoice row reads that issuer's other per-club threads, so the unread count clears; and a reading position that differs on another device no longer shows "Conversation Sync Needs Attention" with a Retry that could not settle it.

The dock's request pacing is unchanged.

## So it cannot drift again

`tests/dock-tab-mirror-is-not-a-draft.law.test.ts` pins the behaviour, the stored record's exact fields, `CONTINUITY_CONTRACT_VERSION` and a digest of the controller's code with comments removed. Any code change turns it red and names the World Hub files to change with it. World Hub needs the same code, version and digest pin; until it has them its tabs keep the three gaps above, and the record stays compatible both ways.

A tab still running the previous Club Arena build can write the letter back until it is reloaded.
