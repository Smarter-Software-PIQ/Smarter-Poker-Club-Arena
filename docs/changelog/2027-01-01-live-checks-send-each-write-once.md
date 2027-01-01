# 2027-01-01: live checks send each write once

**Seen.** Post-Deploy E2E failed in seven places on one release (alert 371597), most of them with `empty response body`.

**Cause.** #15575 gave the sign-in retry to every Supabase client the live checks build. A client sends all its requests through that function. It read the empty body of a successful write as a gateway fault, sent the write up to five times, then reported a 502. It also replayed sign-outs, which then failed because the session was gone.

**Fix.** Only the password sign-in is retried or rewritten. Every other request goes out once and its answer comes back untouched. The CI copy of the helper had the same replay on a 5xx or a dropped connection, and has the same fix.

**Also fixed.** The tournament favorites check scrolled a game into view, then required the heading above it to be on screen. It now scrolls to the heading too.

**Players were not affected.** The browser's own sign-in code (`authFetchDeadline.ts`) already handles empty answers.
