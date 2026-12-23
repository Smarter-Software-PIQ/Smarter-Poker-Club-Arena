---
group: Process Defects Found On The Way
options:
  [
    omahaFlopFacingBetEv,
    omahaFacingBetEvShownField,
    omahaFlopDefenceIsPriced,
    omahaReraisedFlopFoldIsPriced,
    omahaRaisedOwnBetReadsRaiserRecord,
    plo6FacingBetIsPriced,
    plo6FacingBetIsPricedV2,
  ]
guards:
  [
    tests/a-grade-before-a-source-fix-is-not-evidence.law.test.ts,
    server/src/engine/anOmahaFieldSamplerIsCoveredByTheFieldDrawLaw.law.test.ts,
    server/src/engine/HorseOmahaFieldDrawsAreIndependent.law.test.ts,
  ]
---

### A grade taken on the shared walk is not evidence (#13811 follow-up; PLO lead-24 worker harden24, 2026-12-20)

- What #13811 fixed and how it broke: see `omaha-multiway-field-draws-share-one-walk.md` (the field of five Omaha joint samplers was drawn with the bettor's golden-ratio walk since #11929's era, 2026-11-24). Verified 2026-12-20 from source: the fix is in the samplers themselves (each field player draws from his own seeded stream, `HorseOmahaFieldDraws.ts`); it is not a patch.
- Why it could come back unseen: (1) the field-draw law names its five samplers in a hard-coded import list; a sixth sampler written with one walk step for every player would not be tested; (2) nothing tied an option's earlier grade to the fix. The graded-code check hashes only the files an authority doc lists; none of the seven docs lists the samplers and none has a Graded-Code line, so a doc rewritten to "Evidence MET" on an old grade would have passed it, and the switch checks only that sentence.
- Recorded grades, each predates the fix and needs a fresh grade on the fixed code before any switch: `omahaFlopFacingBetEv` (graded 2026-11-17 to 2026-11-19 on the shared walk; on until 2026-11-24, off since, doc states no evidence line); `omahaFacingBetEvShownField` (declared evaluation FAILED 2026-11-18; Evidence NOT MET); `omahaFlopDefenceIsPriced` (no recorded grade; doc states no evidence line); `omahaReraisedFlopFoldIsPriced` (WOO96 audit replay 2026-12-01; Evidence NOT MET); `omahaRaisedOwnBetReadsRaiserRecord` (real-node replays 2026-12-01; Evidence NOT MET); `plo6FacingBetIsPriced` (declared evaluation FAIL, measured harm, 2026-11-20; off-only); `plo6FacingBetIsPricedV2` (declared F6/M6 evaluation and real-card grade 2026-11-22; Evidence NOT MET). Every one of these grades ran on the shared walk.
- Hardening 1 (`anOmahaFieldSamplerIsCoveredByTheFieldDrawLaw`): the samplers are found from source: every engine file holding the golden-ratio walk step must import the field-draw streams, and every sampler and every user of the streams must be imported (so exercised) by the field-draw law. On the code before #13811 it fails on all five samplers.
- Hardening 2 (`docs/horse-source-fixes.json`, `scripts/ops/horse-source-fix-lib.mjs`): the record of source fixes that invalidate earlier grades, with the files each changed and the options whose grades it invalidates (the seven: the options that pass a field to the samplers, measured by walk23's counting replay). The switch's preflight (`horse-option-switch.mjs`, check 11b `GRADE_PREDATES_SOURCE_FIX`) refuses `on` and `on_shadow` for a named option until its authority doc carries a Graded-Code line graded on a later day than the merge; it warns on `shadow` (shadow acts on nothing and is how the fresh evidence is gathered) and exempts a rollback. The law `a-grade-before-a-source-fix-is-not-evidence` holds the record to the source (the fix's files are exactly the streams and the files that draw from them), fails a named doc that claims Evidence MET without a later grade, and fails on the switch library before this check (no refusal for any of the seven). This extends the graded-code check (which compares a listed file's hash) with the case it cannot see (a shared file changed under an option whose doc does not list it); it does not duplicate it.
- RULE: a PR that fixes shared decision code adds an entry to `docs/horse-source-fixes.json` naming the options whose grades it invalidates.
- Gap (open): the options list of a fix is measured (a counting replay), not derived statically; a static check of which call sites pass a field to the samplers is not built.
