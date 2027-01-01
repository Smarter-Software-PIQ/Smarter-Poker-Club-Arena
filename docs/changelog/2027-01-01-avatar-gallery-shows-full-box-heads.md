# The Avatar Gallery Shows Large, Full-Box Heads

**What was wrong.** On a phone every avatar was the full-body figure in a 58px circle, so the face was about 15px. The table moved to head-and-shoulders crops (`seatPortrait.ts`); the gallery never read them.

**Fix.**

- `AvatarHead` draws every avatar in the gallery as the table does: head and shoulders filling a square box. Two to a row on phones: 184px at 393px wide, from 58px.
- 125 head tiles (512px at most, 5.4 MB in total, about 38 KB each), cut from the 1024px World Hub originals with the table's own window by `scripts/build-avatar-heads.py`. The small table art would be soft at this size. The folder is named after the art revision, so no address is ever overwritten.
- A player's own portrait, or a library avatar with no tile yet, is cropped in place to the same window.
- The preview and the search now scroll away and the tabs stay, so the avatars get the screen. The VIP notice moved above Done, where it is seen from anywhere in the grid.
- Style tiles show each frame and aura on the player's own head.
- No green or gold in the gallery's own badges and status.

**Guard.** `tests/avatar-gallery-shows-full-box-heads.law.test.tsx`. It fails when the art revision moves without new tiles.

## Search

**What was wrong.** Search failed silently. It read only the open tab, so "wolf" typed under Presets found nothing while the wolf sat under VIP; the phone's Search key did nothing; and the keyboard covered the results.

**Fix.** A search covers Presets, VIP and Mine, by name and by the catalog's own tags, and says how many it found. The Search key closes the keyboard. Tapping the field folds the preview away so results start above the keyboard. Tests: `tests/unit/AvatarGalleryAccessibility.test.tsx`.
