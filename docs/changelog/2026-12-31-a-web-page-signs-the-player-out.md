# A web page no longer signs the player out (2026-12-31)

On December 31 the network in front of the login service answered some requests with a web page. The auth library
took a 403 or 429 page for a refused refresh token, deleted the saved session and signed the player out, although
the login service had never answered.

`fetchAuthWithDeadline` now reports a refusal that is not JSON as 503, which the library reads as "could not ask".
The session is kept. A refusal in JSON, which is how the login service answers, still ends the session.

World Hub carries the same change. Evidence: `docs/production-alerts/evidence/a-web-page-signs-the-player-out/`.
