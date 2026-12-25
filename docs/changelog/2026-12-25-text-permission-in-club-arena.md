# Low chips texts can be turned on where a player runs out of chips

The permission to text a player who is low on chips lived only in World Hub's Notification Settings, and nobody had
opted in. The same choice now also shows in the wallet and as one small line under the out-of-chips popup's keys.

- `src/components/wallet/LowChipTextsChoice.tsx` shows it, `src/lib/lowChipTexts.ts` reads and saves it through
  World Hub's `/api/notifications/low-chip-texts`.
- The label, the terms and their version come from that route. This repository keeps no copy (a test scans `src`), so
  the version recorded is always the one that was on screen. Until the route sends the words, nothing shows.
- It is never checked for the player, no other button records it, and Save appears with the full terms.
- Without a verified number there is a link to verify one and no box. When the route cannot be read, nothing shows.
- In the popup it loads after the popup is open and holds its room, so the two keys never wait or move. It is not
  offered once the answer is yes, and once shown it stays away for 30 days on that device.
- In the wallet it turns off the same way it turns on.
- The popup takes the shared modal's documented opt-out (`popupChassis="none"`): the shared dress drew a second frame
  behind anything below the console, which its own sheet already said it should not.

Tests: `tests/components/lowChipTexts.test.tsx`.
