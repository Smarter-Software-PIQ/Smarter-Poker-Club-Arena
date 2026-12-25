# The Origin Installer Reads Its Proof Without A Pipe

Date: 2026-12-10

`.github/scripts/origin-config-install.sh` proves on the host that a reloaded Caddy sends the security headers. It read the header block with `printf '%s\n' "$HEADERS" | head -1 | grep -q ' 200'` and `printf ... | grep -qi "^$NAME:"` under `set -o pipefail`. A reader that exits on its first match can close the pipe while the writer is still writing; the writer then dies of SIGPIPE, pipefail makes the whole test false, and a header that was served reads as missing. The installer then puts a good install back.

Seen on PR #13092's Client Unit Tests shard 1 (run 48562303190, job 149207967527): `tests/the-static-origin-sends-its-security-headers.law.test.ts` got `restored` where `installed` was right, while the same test passed on other runs of the same main. Reproduced on Linux with the exact constructs: a few failures per 10,000 pipelines under load (8 parallel loops of 4,000); the here-string form had 0 failures in 128,000 reads under the same load.

The proof now reads the block through here-strings (`grep -q ' 200' <<< "${HEADERS%%$'\n'*}"`, `grep -qi "^$NAME:" <<< "$HEADERS"`). Nothing else in the installer changed. The law gains one guard: the local proof never pipes the header block into `head` or `grep -q` (it fails on the old installer, passes on the new). No assertion was removed or loosened.

Running the law on macOS fails its compare-and-swap cases with `refused-no-staging`: the installer uses GNU `chown --reference` and `chmod --reference`, which BSD lacks. The installer runs on the Linux origin host and CI is Linux, so that is a local-only effect, not a CI failure.
