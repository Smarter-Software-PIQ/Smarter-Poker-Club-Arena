# The estate audit says what it can see (2026-12-24)

- Club Arena is audited with an administration READ token. GitHub shows a ruleset's bypass list only to a caller that
  could change it, so that one field was missing and the audit reported the whole repository as unverified, asking for
  a permission the token already had. It now checks every rule it can see and prints that the bypass list was not
  checked. The list was read by hand on this date for all three rulesets: empty.
- `queue-pr.sh` and `agent-open-pr.yml` left the byte-identical list: the first only served the retired autopilot, the
  second is deliberately each repository's own and pinned by its own tests.
- This repository's own deliberate variant is its reviewed copy, so an edit here is no longer an alarm.
- `agent-workspace.sh` no longer exits 1 after making a tree in a repository without a policy bundle
  (smarter-poker-workers). The other four repositories get this copy: theirs were two months old and lacked the
  lock that stops parallel checkouts and the proof that the external drive is writable.
- Protection is judged on every active ruleset that covers `main`, added together, as GitHub applies them. Only the
  first one listed used to be judged. Club Arena lists a switched-off "RELEASE FREEZE" first, and a bypass actor on
  any other ruleset would have gone unseen in every repository.
