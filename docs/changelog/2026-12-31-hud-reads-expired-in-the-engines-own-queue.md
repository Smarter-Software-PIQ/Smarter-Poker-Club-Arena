# Opponent profiles stop failing to load after an engine cutover

After each cutover every table asks for its players' profiles at once. The two-second limit on a read counted the time it waited in the engine's own queue, so many reads were abandoned before they were sent and then asked for again. The store now sends eight seat loads at a time and starts the limit when a read is sent.

Alert 466430. Cause, evidence and guard: `docs/horse-root-causes.d/hud-reads-expired-in-the-engines-own-queue.md`.
