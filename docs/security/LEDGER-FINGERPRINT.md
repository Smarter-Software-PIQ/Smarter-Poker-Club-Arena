# The ledger's daily fingerprint, kept off-site

## The threat

Someone with database master access: a leaked `postgres` password,
`DATABASE_URL` or service key, a compromised dashboard or MCP session, or a
migration applied by hand. With it they can rewrite `public.chip_ledger`
history (credit themselves a year ago, delete the leg that paid someone, move a
leg across a day) and, in the same breath, everything the database keeps to
vouch for that history:

- `row_hash` and `chain_seq` on each row (`fn_ca_chip_ledger_enrich`);
- `ca_ledger_day_manifests` and `ca_ledger_day_manifest_restatements`;
- the append-only trigger (`fn_ca_journal_append_only`) and its mutation log;
- the functions that verify all of these (`fn_ca_verify_ledger_chain`,
  `fn_ca_ledger_day_manifest`, `fn_ca_daily_attestation`).

Every check that runs inside that database then agrees with the forgery. The
existing git anchor (`docs/attestation/chip-ledger-days.tsv`,
`scripts/ci/anchor-ledger-days.mjs`) compares git with the manifest the
database stores and accepts any change the database's own restatement log
explains, so a master who also writes a restatement row passes it; it is also
appended only by a reviewed pull request and was 18 days behind on 2026-12-11.

What a master cannot do with database access is change a git branch.

## What this keeps, and where

After each America/Chicago day has settled (two hours past its midnight, so a
transaction still committing at midnight is inside it), the `Ledger
fingerprint` workflow (`.github/workflows/ledger-fingerprint.yml`) reads that
day of `chip_ledger` with plain SELECTs in a read-only session and hashes it in
the runner (`scripts/ci/ledger-fingerprint.mjs`):

- the row form is the day manifest's own canonical line
  (`id|amount|from_type:from_id>to_type:to_id|category|epoch|row_hash`,
  ordered by `created_at, id`, joined by newlines, sha256), so one definition
  of a ledger row serves both;
- no database function computes the answer: a master can replace a function as
  easily as a row;
- the line is chained:
  `chain = sha256("v1|" + previous chain + "|" + day + "|" + rows + "|" + net + "|" + day sha256)`,
  starting from 64 zeros.

It appends one JSON line per day to `chip-ledger/chicago-days.jsonl` on the
dedicated branch **`ledger-fingerprints`** of this repository, with the
workflow's own `GITHUB_TOKEN` (no new credential), fast-forward only, never
forced. The branch holds nothing else.

```
{"v":1,"day":"2026-12-10","tz":"America/Chicago","from":"2026-12-10 06:00:00+00","to":"2026-12-11 06:00:00+00",
 "rows":40740,"net":"...","first_seq":"...","last_seq":"...","day_sha256":"...","prev":"...","chain":"...","anchored_at":"..."}
```

## The verifier, and the alarm

Every run, before it appends, the workflow:

1. re-checks the whole store: every line parses, days are consecutive, every
   `prev` is the line before's `chain`, every `chain` matches its own content.
   Any edited, inserted, deleted or reordered line fails here;
2. recomputes from the journal the newest stored day and one more chosen by a
   rotation keyed on the hour (so every stored day is re-read within days) and
   compares rows, net, sequence range and sha. Any edited, inserted or deleted
   ledger row in that day fails here; the message also names the rows whose
   `row_hash` no longer matches their own content (the v1 formula of
   `fn_ca_verify_ledger_chain`).

On a mismatch the job fails, opens (or comments on) one issue titled
"Ledger fingerprint: a past day no longer matches its off-site copy", and
records `LedgerFingerprintMismatch` (source `ledger-fingerprint`, warning,
addressed to the fleet, class `money_integrity`) in the Production Alerts inbox.
The issue is the reader that does not depend on the database being honest.

To re-check one day by hand (read-only):

```
git fetch origin ledger-fingerprints && git show origin/ledger-fingerprints:chip-ledger/chicago-days.jsonl > /tmp/store.jsonl
DATABASE_URL=... node scripts/ci/ledger-fingerprint.mjs verify --store /tmp/store.jsonl --day 2026-12-10
```

## When it fires

Do not edit the store. Read `ca_ledger_mutation_log` for that day (a sanctioned
change keeps the old row), compare the restatement log, and treat anything
unexplained as a database compromise: open the emergency money freeze
(docs/security/INCIDENT-RUNBOOK.md, step A), rotate the database credentials,
and restore the day from the Backup copy. A sanctioned maintenance change to a
past day is also a mismatch here, on purpose: it is recorded, with its reason,
in the issue it opens.

## What it does not cover

- A day before the first anchored line (the store starts at the day before the
  workflow's first run). Older days remain covered by the in-database manifests
  and `docs/attestation/chip-ledger-days.tsv`.
- A forgery made before the day is anchored (within about 26 hours). The money
  tripwire (docs/security/MONEY-TRIPWIRE.md) is the alarm for that window.
- Someone who controls this repository's `main` and Actions as well as the
  database. A ruleset forbidding force-push and deletion on `ledger-fingerprints`
  (as `main: no rewinds` does for `main`) would close the branch half of that;
  it is a repository setting and is not applied by this change.

## Proof

`bash tests/sql/ledger-fingerprint-2026-12-11/run.sh` (PostgreSQL 17, never
production; set `PG_NODE_DIR` to a checkout with `node_modules`): 17 cases, all
pass. A master (triggers off) who edits one amount, edits it AND recomputes its
`row_hash`, inserts a forged row, deletes one row, or moves a row across a
Chicago midnight is detected on the right day; a change to the day not yet
anchored raises nothing; the mismatch reaches the Production Alerts inbox; and
editing, inserting or deleting a line of the store breaks its chain.
`node --test scripts/ci/ledger-fingerprint.test.mjs` pins the store half in CI.
