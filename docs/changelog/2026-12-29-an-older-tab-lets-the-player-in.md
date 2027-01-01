# An older tab lets the player in

A phone can bring back a days-old Club Arena tab. Until December 24 the client asked for its own exact
Terms revision, so such a tab stops a player who has since accepted newer ones, and
`fn_ca_accept_terms_revision` refused every Accept there. On December 29 a player who had accepted the
current Terms at 2:12 PM Central was refused three times at 3:36 PM in a tab from December 24.

`20261229231053` answers yes when the player already holds newer terms. It writes nothing: the newer
acceptance and its time stay as they are. An unknown revision is still refused, and a player with no
newer acceptance still gets exactly the revision they were shown recorded. Proof:
`scripts/ci/test-terms-revision-postgres.py`.
