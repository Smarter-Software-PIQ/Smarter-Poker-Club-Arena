# A Held Pull Request Names Its Reviewer

**What happened.** On December 31 fourteen finished database fixes were open as
`[HOLD: MIGRATION]`. Each waited for somebody else to review and install it, and nobody had been
told. The oldest had been open since the evening before.

**Why.** The hourly watch leaves a held pull request out on purpose, because somebody decided to
hold it. Nothing asked who would end the hold, or when, so "held" and "forgotten" looked the same.

**Now.** A held pull request carries two lines in its description, `Reviewer:` and `Review-By:`
(PUBLISHING.md, "Push and protected merge"). The same watch, in the same issue, lists it under
"Held And Nobody Is Looking" with its age when that time has passed, or when it names neither two
hours after it was opened. A draft without a hold mark has a day. A time without a zone, a
placeholder, and a time more than seven days ahead do not count.

It still only reports. It merges, closes and pushes nothing, and it ends no hold.

**What stops it coming back.** `tests/the-pull-requests-are-looked-after.law.test.ts`.
