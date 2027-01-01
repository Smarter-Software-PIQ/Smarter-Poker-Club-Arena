# The club certificate sends chips in a chat

The standalone club certificate now sends a player 0.05 chips and takes them back through the two doors a Messenger chat
uses, after every change to the engine. It asks each door twice with one key, tries a claim as a player, and ends with
every chip where it was (`scripts/ci/standalone-club-messenger-case.mjs`, added by #15724).
`standaloneClubCertification.test.ts` fails if the certificate stops calling it.
