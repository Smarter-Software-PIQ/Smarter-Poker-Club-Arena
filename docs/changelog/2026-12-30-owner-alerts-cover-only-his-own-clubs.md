# Owner alerts cover only his own clubs (2026-12-30)

**What the owner saw.** "Tournament Did Not Start: Quickshop Bounty Run (POW poker)". POW poker belongs to another person. The event had one of the three players it needed. "Do not give me random notification's from random clubs I am not a part of."

**Why.** The alert counts every club on the platform, and the owner page sent it to the platform recipient without asking whose game it was. Two of these reached him, both from POW poker on December 30.

**The fix.** `smarter_private.ca_club_is_the_owners` answers whose club a game is in: one he owns or is an active member of, or one in a union he owns. `ca_owner_alert_subject` lists only those games. If none are his, `fn_ca_a_real_alert_reaches_the_owner` stops before the bell, the push, the Messenger copy and the cooldown state, so another club's event cannot delay an alert about his.

**Unchanged.** Engine-wide outages, money checks, release alerts and hand-delay alerts. Every alert row is still recorded for the agents. A game whose club cannot be read still pages.

**What keeps it fixed.** The PostgreSQL test replays the POW poker event for every kind of game alert, and the law refuses a list of games that does not ask whose club each one is in.

**Installed after** `20261231035435` and `20261231060107` (December 31). Their frozen tournament, blocked settlement and knockout rules are carried unchanged, and their own replay test now also runs against this definition.
