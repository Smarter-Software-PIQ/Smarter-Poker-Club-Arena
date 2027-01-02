# The Magazine ad opens ready to read

Owner, January 1, 2027: a tap on the magazine must open the current issue's readable version, with no other button
or page in between.

**Why it did not:** the ad used the issue's plain address. That address opens the page-by-page flipbook, where a
phone shows "Reader View Is Easier To Read On A Phone" and waits for Open Reader View.

**Now:** the ad adds `?view=reader` to the newest published issue's address, both for the built-in ad and for the
address the database sends. A new issue follows by itself.

Pinned by `tests/the-lobby-ad-stays-as-dan-approved-it.law.test.tsx`.
