# The help mark is tapped at 44px (2026-12-22)

The live phone check (Post-Deploy E2E, `financial-admin-deep.spec.ts`) went red
on the CSV Exports console: "How This Statement Works" is an 18px control.

Cause: #13955 moved the statement's explanation behind the shared `DataHelpTip`
"?", which had always been drawn and tapped at 18px. No console under that check
had used it before, and nothing before merge measured it.

Fix, in the shared style, so every "?" gets it: the mark is still drawn at 18px
and now has a 44px tap area. Measured in Chromium at 393px: a tap 20px from the
centre missed before and opens the help now; the drawing is byte-identical.

`tests/unit/explanationsSitBehindTheQuestionMark.test.ts` pins the size.
