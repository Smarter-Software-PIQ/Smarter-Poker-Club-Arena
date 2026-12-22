---
group: Process Defects Found On The Way
options: []
guards: [server/src/services/supabase/theStoredPositionFollowsTheBlindsPosted.law.test.ts]
kind: process
---

### The stored position was one seat wrong with a dead small blind (PLO lead-24 worker evfix25, 2026-12-22)

- Symptom: in tournament hands whose small blind is dead, `ca_hand_facts.position` named the big blind SB, the first seat to act BB and every later seat one off. Hands with a person: 1,236 since Sep 26, 8,740 seat rows, 1,256 of them people's; the big blind is stored as SB in 1,228. The steal and blind-defence flags that read the position followed.
- Why and how: `derivePosition` counted seats from the button. On 2026-09-25 tournaments moved to the dead-button rule and the small blind could be nobody. The empty BUTTON seat was handled on 2026-10-21 (hand 43306703); the empty small blind was not, because the function is given only the button and the dealt seats, never who posted. The same missing input as in the Horses' own seat roles.
- Fix: the posts are read from the hand's own action log (`postedBlindSeatsFromActions`) and the seats named by the shared source (`HorseSeatRoles.deadSmallBlindRing`). Every other hand is named exactly as before.
- Guard: the law compares the names with the order the players really acted in, in six recorded hands, not with a second position function; and the census of button walks now lists the file as closed.
- Gap (open): rows already stored keep the old name. The big blind of such a hand is known for ever for hands with a person (`hand_history` keeps them), so they can be corrected by a separate migration.
