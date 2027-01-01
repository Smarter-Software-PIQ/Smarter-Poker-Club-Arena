# An engine that cannot be built cannot merge

**Seen.** On December 25 the engine grew past the memory its release image compiles in.
#14572 merged with "Compile the engine and contain a real build OOM" red, and the release
found out instead.

**Why.** That check lives in a workflow that runs only for engine files, so it cannot be a
required check: GitHub waits for ever for a required check that never starts. A red one
beside green required checks stops nothing.

**Fix.** Its eleven-second part, the exact compile under the image's fixed heap, now also
runs in "Server Dockerfile build & hist215 native smoke", which the required check "Server
Engine (typecheck + tests)" waits for on every engine change. The rest of that workflow takes
25 minutes, 20 of them a calculator memory measurement, and stays where it is.

Law: `tests/server-dockerfile-smoke-ci.law.test.ts`.
