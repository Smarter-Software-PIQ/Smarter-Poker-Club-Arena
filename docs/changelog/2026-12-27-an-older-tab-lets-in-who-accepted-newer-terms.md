# An older tab lets in who accepted newer Terms

At 3:48 AM Central on December 27, minutes after new Terms went live, the database refused four acceptances in 27 seconds.
The account had already accepted the newer Terms; the tab still showed the older ones, and the database rightly will not
put older Terms over newer. The tab showed an error each time and could not be passed without a reload.

A refused acceptance now reads the player's status again, past the profile cache. If newer Terms are on file he goes in;
otherwise the error stands and the Terms stay up. Nobody gets in without an acceptance the database holds. Pinned in
`tests/unit/TOSGateReadiness.test.tsx`.
