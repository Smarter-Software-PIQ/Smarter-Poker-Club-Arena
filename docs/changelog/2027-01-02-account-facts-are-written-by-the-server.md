# Account facts are written by the server

Permission corrected. A player's sign-up date and lifetime hands are set by the server. A birthday entered in Edit Profile now follows the rule the age gate already had: 18 and over, and set once. A save that carries the value already on the row passes, and a save without a birthday keeps the date on the row, so Edit Profile works as before.

`premium_feature_access` loses a policy and grants left from before it was written by the server only.

No existing row is changed. Staff correct a mistyped birthday through the server role; there is no staff screen for it yet.

Proof: `tests/unit/accountFactsAreWrittenByTheServer.pg.test.ts` runs production's own guard, age gate and hand counter on PostgreSQL as an ordinary signed-in player.
