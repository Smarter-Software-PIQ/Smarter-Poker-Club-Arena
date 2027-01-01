# The hero is never the big one

Dan, 2026-12-30: "WHY IS THE HERO LARGER THEN THE OTHER AVATARS AND COVERING SO MUCH OF THE TABLE SPACE?"

## Why it broke

- **Six-max.** #15162 enlarged every portrait but the top one by up to 33%. The side chairs are cropped by the rail and the board; the hero is not, so only he was shown at the full size. Its checks compared image boxes, which were equal, and put a floor under the sides but no ceiling over the hero. Fixed in #15200.
- **Nine-max.** The bottom chair's slot is 4/3 of a side chair's. #11058 (November 16) kept that third in the portrait on purpose, and two laws then held the hero to a 187px minimum, so every check defended the larger hero. #15162 grew him again to 227 against 170 for the sides.
- **The live showdown check.** #15198 replaced the gold rank with the ice-blue one, but `showdown-beats.spec.ts` ran only after a publish, so its stale line was found on the live site instead of in the pull request.

## What changed

- `SeatSlot.css`: a full-ring hero gives back the extra third of his slot. He now measures 170.5, the same as every side chair. `nineSeatHeroArtRatio` reads the same `--hero-art-ratio`, so the side chairs keep their size.
- `mobileAvatarSize.ts`: the separate 187px hero minimum is gone. He shares the ring's own floor.

## What stops it coming back

- `tests/mobile-avatars-never-ratchet-smaller.law.test.ts` ties the hero's zoom to the ring's: change one without the other and it fails.
- The occupied, observer and mobile artwork browser cases require one height for the hero and the side chairs.
- `phone-table-layout.pw.ts` now has a ceiling as well as a floor for the hero, in the built app, on six and nine seats.
- `showdown-beats.spec.ts` runs against each pull request's own build, as well as after a publish.
