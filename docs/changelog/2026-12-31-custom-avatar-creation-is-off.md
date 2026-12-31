# Custom avatar creation is off (2026-12-31)

Dan: "just hide the custom avatar creation for now. it has too many bugs and is too expensive
to run. Hid it everywhere it currently exists so nobody has access to it".

`CUSTOM_AVATAR_CREATION_OPEN` (`src/components/customization/customAvatarCreation.ts`) is
`false`. The Avatar Gallery no longer shows Create Custom Avatar, Create VIP Avatar or the
example strip, to anyone. Quick Avatar, the library, styles and saved portraits in Mine are
unchanged.

The World Hub refuses the paid image calls on its own switch, which covers any app version
still open. Pinned by `tests/custom-avatar-creation-is-off.law.test.tsx`.
