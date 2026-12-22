# tests/a-gateway-release-brings-its-verifier.law.test.ts

Every private-record gateway release installs the pinned official signature verifier on the static origin before it activates, in its own job with its own identity: activation cannot start without it, the download is proven against two reviewed hashes, and nobody installs it by hand.
