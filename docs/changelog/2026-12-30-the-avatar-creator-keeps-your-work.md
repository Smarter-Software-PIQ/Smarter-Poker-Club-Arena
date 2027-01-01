# The avatar creator keeps your work

- A hidden tab reloads itself into a new build (`NewVersionBanner`). The creator
  never said it held unsaved work, so checking another app during the twenty
  seconds a portrait takes lost it. Found live at 16:56 Chicago: build
  `64c2455b8` reloaded the page mid-generation. It now holds `holdUnsavedWork`
  from the first word until it closes.
- Reference photos over 3 MB were refused, which is most phone cameras. The photo
  is drawn at 1536 px and sent as a JPEG (Safari cannot encode WebP).
- Regenerate and Apply Edit threw away the portrait on screen. The last six stay
  in a row and any of them can be saved.

Test: `tests/unit/AvatarCreator.keepsWork.test.tsx`.
