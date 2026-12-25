# Every migration runs the alert classification proof (2026-12-25)

**What was wrong.** #14344 merged green at 01:10Z and broke
`test-reliability-alert-classification-hardening.py` for every pull request that
ran it afterwards. The proof installs each later migration that adds an alert
class row, but it only ran when monitoring files changed, so #14344 never ran it.
Its migration `20261224221525` also rewrites `fn_sp_digest_attention`, which the
test database does not have.

**Fix.** The proof now runs for any migration. For a file that also edits a
function it runs only the class row; that part is #14341's change, copied here
unchanged so main is repaired without waiting for the next migration window.
The proof can also run on a root session, as its siblings do.
