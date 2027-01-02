# Borrowed Horses play events in every standalone club

The events stage leaves `certification`. An owner of a club outside a union may now turn Horses on for Sit & Gos and
tournaments. It turns them on for nobody: each owner does that himself.

- Run 53337074633 passed every step on production on January 2, ending at 12:22 PM Central. A borrowed Horse took the last
  place of a three-handed Sit & Go 40 seconds after it was made, won it, and its 2.70 went to the club's bank. A second
  Horse joined a waiting player and went home with its entry the moment the owner turned Horses off.
- The owner's record that counts events (#15879, migration `20270102082624`) is installed.
- To undo it: `node scripts/ops/club-horses-emergency.mjs events-off "why"`.
