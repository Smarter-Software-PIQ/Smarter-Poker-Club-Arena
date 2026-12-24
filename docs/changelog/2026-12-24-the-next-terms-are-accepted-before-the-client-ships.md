# The next terms are accepted before the client ships

#14220 changed the Terms of Service, and the client on main now sends revision `2026-12-24-8dec828dc0465029`. The
database accepted only the December 23 one and the one before it. `a-terms-change-never-locks-players-out` failed, which
kept that client from being published. No player was refused, but no other client change could publish either, and no pull
request could go green.

Migration `20261224103524` accepts the new revision and the one the published client sends. The rules are unchanged: the
exact revision shown is recorded, and an older one never replaces a newer one.

World Hub's `/api/club-arena/accept-tos` held its own list and would have refused the new revision too. World Hub #4696
removes that list. **It must be live before this file reaches main**, because the next client publishes minutes later.
