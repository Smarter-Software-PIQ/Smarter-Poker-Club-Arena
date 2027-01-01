# The Avatar Creator Stays In The Page

**What players saw.** Create VIP Avatar did nothing, or opened a second page and never reported back.

**Cause.** `AvatarService.openAvatarSelector()` called `window.open` on the Hub avatar page. A blocked popup returned no error, so the tap failed silently. A popup that did open could not tell Club Arena what was saved, and Mine read only the active mirror, so a saved portrait vanished as soon as another was picked.

**Fix.** The launcher is deleted. The gallery, the profile page and both table controls open `AvatarCreator` in the page. It generates, refines and saves through the Hub API, shows every refusal, and applies an avatar only when the receipt names that exact preview. Mine reads `custom_avatar_gallery`.

**Guard.** `tests/the-avatar-creator-stays-in-the-page.law.test.ts`, the creator cases in `tests/unit/AvatarGallery.busy.test.tsx`, and `tests/unit/avatarOwnershipUnlocks.test.ts`.

Table layout changes that had been added to this branch were removed; they belong to the table lanes.
