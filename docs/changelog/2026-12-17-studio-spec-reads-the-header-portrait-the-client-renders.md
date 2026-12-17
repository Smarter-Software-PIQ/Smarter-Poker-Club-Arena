# The Table Studio Production Spec Reads The Header Portrait The Client Renders

## What failed

Production Post-Deploy E2E run 49950091614 (client revision fbf4a9ef) failed
`tests/e2e/production-customization-realtime.spec.ts`, "every free cosmetic
applies, persists, syncs to another device, and stays isolated from another
player", in `expectHeaderPortrait`:

- expected `src`: `/avatars/table/free_samurai@2x.webp`
- received `src`: `https://smarter.poker/avatars/table/free_samurai@2x.webp`

Nothing a player sees was wrong. The portrait was the right avatar, loaded from
the right place.

## Cause

The spec was stale, not the product.

Pull request #13267 (commit `673c7abda1`, December 12, 2026, "fix(avatars):
harden resolvers ...") changed `src/components/navigation/GlobalHeader.tsx`
(lines 135 to 141) to prefix the World Hub origin onto a relative `/avatars/*`
path. That change is deliberate and correct: library avatar files live on the
World Hub origin, not on Club Arena's static origin, so a relative path only
resolves when the page happens to be served from `smarter.poker`. Loaded from
`ca-static.smarter.poker` or a native build it would not resolve. Every other
avatar surface already uses the same origin (`getAvatarWithFallback` in
`src/utils/avatarGenerator.ts`, `AgentCashoutPanel`).

The same pull request updated the header's component test
(`tests/components/GlobalHeader.test.tsx`) to the absolute address. It did not
update the production spec, which still compared the `src` attribute to the
stored relative value. That spec runs only after a deploy, so no check before
merge could see that the two disagreed.

On the public site both addresses are the same file on the same origin, so
there is no caching or cross-origin difference for players.

## Fix

- `tests/e2e/support/headerPortraitSource.ts` (new): one pure function,
  `expectedHeaderPortraitSrc(storedUrl)`, giving the exact address the header
  renders for a stored avatar value.
- `expectHeaderPortrait` in the production spec now takes the stored value,
  derives the rendered address from that function and compares the `src`
  attribute to it exactly. It still waits for the image to finish loading with a
  real width, and it now also checks that the image the browser loaded
  (`currentSrc`) is that same address, so a fallback image cannot pass.

The assertion is stricter than before, not looser. A different avatar, a
different origin or a fallback still fails.

No product code changed.

## What pins it

`tests/unit/theHeaderPortraitSpecExpectsWhatTheHeaderRenders.test.tsx` runs in
the unit suite before merge. It renders the real `GlobalHeader` with the two
avatar values the production spec stores (read out of the spec file), plus
other library and storage addresses, and requires the rendered `src` to equal
what the spec's helper expects. It also requires the spec to keep deriving its
expectation from that helper and to keep comparing exactly.

Checked by mutation: with the helper returning the stored relative path (the
old expectation), three cases fail.

If the header's avatar resolution changes again, this unit test goes red in the
same pull request, and the helper is the one place to update.
