# 2026-12-09: Preserve the shared tournament title size at narrow widths

## Cause and correction

The published lobby appearance check exposed one remaining boundary in the shared text fitter. At a 390 px viewport with a 378 px compact card, "Satellite Into Nightly 20K" fitted onto one line at 18.1868 px instead of the shared 18.522 px. The valid two-line candidate restored the full size, but the fitter required more than a five-percent improvement before choosing it.

The strict `wrapBelow: 1` option now accepts any strictly larger computed wrapped font. Other thresholds retain the existing five-percent preference. Width measurements, maximum lines, minimum fit, bounded passes and resize/font scheduling are unchanged. Equal or smaller wrapped fonts still lose the comparison.

This follows PR #13029. It preserves the published Classic, Lightning, Madness and tournament styling, pill removal, Midway Free Buy display name and corrected chip artwork. No engine, database, schedule or player-state behavior changes.

## Regression protection

- A controlled DOM measurement test reproduces the near-fit failure before the source change and passes afterward. Four controls cover default and nonstrict callers, a smaller wrapped CSS font, and an already-fitting title.
- The maintained compact lobby browser fixture includes the exact satellite title and its real satellite, rebuy and turbo traits.
- The browser matrix retains the original widths and adds the actual 390 px viewport with a 378 px card. Eight cards across five widths, with and without notes, give 80 card checks. Existing title, field, rule, badge and plate clearances remain enforced.

## Verified before submission

The original strict unit regression failed as expected while all four controls passed. The actual-font Chromium regression reproduced the published `fit: 0.9819` signature. After the correction, all 16 focused fitter tests and all 80 Chromium card geometry checks passed without retries; the satellite uses the full shared size across two lines. Full application TypeScript compilation also passed, along with 2,486 selected registry and source-contract checks.

The maintained compact fixture is designed for geometry without a server. Its initial screenshots omitted decorative assets, so they establish text and DOM measurements only. Complete artwork preview evidence is checked separately with the exact checkout assets. Required hosted checks, protected merge, publication and live behavior remain distinct release steps; these local results do not claim publication of this follow-up.
