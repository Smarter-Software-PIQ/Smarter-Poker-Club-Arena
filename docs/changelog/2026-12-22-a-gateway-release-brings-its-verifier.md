# A gateway release brings its signature verifier (2026-12-22, issue #13928)

**What happened.** With the replaced origin's identity corrected (#13953), the first private-record gateway release sent there (run 50989511507) stopped before activating: `spawnSync /usr/bin/gh ENOENT`. The previous gateway kept serving.

**Why.** The root activation helper proves each release's signature with `/usr/bin/gh`. It was listed as a prerequisite and bootstrap checked for it, but nothing installed it. Somebody had put it on the old box by hand, and the box of 2026-12-13 never got it. Same cause as the stale machine id: host state that lived nowhere in the repository.

**Fix.** Job `install-record-gateway-verifier` runs before `publish-record-gateway` in the same release. It downloads the official GitHub CLI 2.86.0, proves the archive and the program against two pinned hashes, and sends the program to the origin on standard input. There, as root, it is hashed again, asked for every option the activation helper uses, and put at `/usr/bin/gh` by one atomic rename. If it is already there, nothing is written. The gateway's own publisher identity still can only activate.

**Hardening.** `tests/a-gateway-release-brings-its-verifier.law.test.ts` pins the order and the scope; `scripts/ci/private-record-gateway-verifier.test.mjs` proves each refusal and runs in the job before SSH. One of its tests reads the activation helper, so a new option there cannot be added without this check knowing it.
