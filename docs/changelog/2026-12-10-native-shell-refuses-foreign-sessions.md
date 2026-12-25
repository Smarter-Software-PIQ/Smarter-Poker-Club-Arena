# The native app refuses a session it did not ask for, and never backs one up (2026-12-10)

Security review lane W3-D (coordinator session_013U37bXeGozRDe2kWtXGsJU).

## Fixed

1. **Session fixation through the custom scheme.** `src/lib/native/deepLinks.ts`
   handed any `#access_token/refresh_token` or `?code=` on ANY link shape to
   `supabase.auth.setSession()` / `exchangeCodeForSession()`. Every auth email
   points at `https://smarter.poker/hub/club-arena` (`src/lib/authReturnUrl.ts`),
   never at `clubarena://`, but any app, page or QR code can open
   `clubarena://lobby#access_token=..&refresh_token=..` and sign the player into
   an account the attacker chose. `parseAppUrl` now returns `authTrusted`
   (true only for `https://smarter.poker` / `www`), and `handleAppUrl` drops
   credentials from every other shape and routes the plain path.
   Test: `tests/unit/deepLinksRefuseForeignSessions.test.ts` (5 of 7 fail on the
   old code).
2. **Android backed up the session.** `android:allowBackup="true"` let Google
   cloud backup and device transfer carry the webview localStorage and the
   SharedPreferences session mirror (`sessionMirror.ts`) to another device.
   Now `allowBackup="false"` with `backup_rules.xml` (API <= 30) and
   `data_extraction_rules.xml` (API 31+) excluding every domain.
   Test: `tests/unit/nativeShellSecurityPosture.test.ts`, which also pins the
   webview posture (no `server.url`, no `allowNavigation`, no mixed content or
   cleartext, ATS on) and that no service key, private key, service account or
   literal JWT ships in `src/`, `android/` or `ios/`.

Ships in the next store binary (a manifest change cannot travel by OTA); the
deep-link fix also reaches installed apps through Capgo OTA.

## Documented, not changed

- `docs/audits/2026-12-10-restore-readiness.md`: backups, retention, measured
  and estimated restore times, gaps (no Storage backup, no Hetzner backups, no
  full restore drill).
- `docs/audits/2026-12-10-dns-hygiene.md`: dangling `social.smarter.poker`
  record and SPF/DMARC/DKIM/CAA recommendations.
