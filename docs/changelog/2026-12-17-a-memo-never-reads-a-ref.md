# A Memo Never Reads A Ref While It Computes

## What Broke

Overnight on 2026-12-17 Lightning deals stopped flying: with an engine arrival window, the deal started on a timer after
the snapshot and roster had landed, and DealAnimation waited for a roster the page already had. Only a later snapshot
unstuck it. Post-deploy production checks were the first to see it; every pre-merge check was green.

## Cause

PR #13456 (commit 09c9d2dc7, "Wave 4A ... render hygiene") folded the Lightning roster gate in
`src/pages/TablePage.tsx` into a `useMemo` keyed on the snapshot and the roster. The gate reads
`dealPresentationHandRef.current`. Writing a ref changes no dependency, so the memo kept the empty seat list it computed
while the ref still named the previous hand. PR #13504 moved the gate back to render time.

## Fix And Hardening

- `eslint-rules/no-ref-current-in-memo.js`, enabled as `local/no-ref-current-in-memo: error` in `eslint.config.js`.
  It reports a ref's `.current` read while a `useMemo` callback computes (reads inside a function the memo returns run
  later and are allowed; `useCallback` bodies run when called and are allowed) and `ref.current` inside the dependency
  list of `useMemo`, `useCallback`, `useEffect` or `useLayoutEffect`. A ref is anything initialised from
  `useRef`/`createRef`, or any name ending in `Ref`. `client-lint-ratchet.yml` fails a pull request on any lint error, so
  the class can no longer merge; its path filter now includes `eslint-rules/**`.
- Escape: `ref-read-in-memo: <reason>` on the read's line, the line above it, or the line above the statement holding
  the hook. A marker without a reason is itself an error.
- Sweep of `src/` found 11 hits in 7 memos. None was a live defect; each is marked with its reason:
  - `useRosterLiveOrder.ts` `useLiveStates` and `ClubHomePage.tsx` `lobbyEntries`: identity caches the memo writes
    itself.
  - `ClubSettingsPage.tsx` `changedFields`: every baseline write bumps `baselineVersion`, a dependency.
  - `DiamondWheelPage.tsx` spin refusal: `quotedEntry` is written with `setState(next)` in the same tick.
  - `TablePage.tsx` `foldReveal`: a tracker only this memo writes (its shape is pinned by `committedFoldIdentity.law.test.ts`).
  - `TablePage.tsx` `lastCompletedHandId`: every viewer and scope ref write lands with a `setHandHistory`.
  - `TablePage.tsx` `heroHandStrengthLive`: the ref is rewritten on every render just above the memo.
  The other Wave 4A changes in #13456 add ref reads only in effects, timers, callbacks and render-prop bodies, which run
  at call time.
- Pin: `tests/a-memo-never-reads-a-ref.law.test.ts` (RuleTester cases, including the exact #13456 shape, and the rule
  staying on as an error).
