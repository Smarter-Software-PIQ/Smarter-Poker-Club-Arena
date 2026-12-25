# server/src/engine/aLightningAnchorReportsAbsentPlayersWithoutRoomSocket.law.test.ts

Pins that a parked Lightning anchor reports absent players who hold neither an anchor socket nor a Lightning room socket anywhere in the process when their open pool session still has disconnected_at IS NULL, with zero horse branching, zero DB reads for active room or anchor players, fail-closed safety invariants, and boot/shutdown wiring in GameServer.
