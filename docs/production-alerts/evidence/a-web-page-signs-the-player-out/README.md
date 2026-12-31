# A web page signs the player out

Alert rows 466620, 466626 and 466628, December 31, 2026. Incident key `sign-in-check-got-a-web-page`.

## What was read

- Between 15:01Z and 15:48Z, some sign-in requests to the login service were answered with a web page
  (`Unexpected token '<', "<!doctype "`). It hit the GitHub runner (Post-Deploy E2E 52982714675, 15:01Z),
  `table-socket-probe` in Frankfurt (15:08, 15:38, 15:43 and 15:48Z) and `login-probe` in US East (15:45Z).
- It was not everybody. Supabase logged successful password sign-ins at 15:38:00.596Z and 15:38:00.807Z,
  around the 15:38:00Z check that failed.
- Post-Deploy E2E 52986177320 failed its own sign-ins the same way between 15:37Z and 15:47Z. Two of them printed the
  library's error class: `AuthUnknownError`. The library uses it only for a refusal whose body it cannot read, and it is
  the class that deletes a saved session during a refresh. So the page carried an error status, not 200.
- The checks passed again at 15:53Z and 16:03Z.
- No other alert in the previous 14 days carries this text.

## What was reproduced

A local server answered a returning player's token refresh with an HTML page, against the plain npm releases of
the two auth-js versions in use (2.90.1 in Club Arena, 2.112.4 in World Hub). The checked-in test runs Club
Arena's own vendored build. A 403 page removed the saved session and raised `SIGNED_OUT` in both versions, and a
429 page did in 2.112.4. A page with status 200 did not.

The checked-in regression tests repeat this through each app's own auth transport. On the old code the 403 and
429 cases fail in both apps, and the 520 case fails in Club Arena.

## What is not known

- Who sent the page, and with which exact error status. The checks kept neither. World Hub's checks now record both.
- Whether any player was signed out. A request stopped before Supabase leaves no Supabase log.
