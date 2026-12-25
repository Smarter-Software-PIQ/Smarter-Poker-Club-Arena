# PostgreSQL installs retain the active signed Ubuntu repositories

## Scope and observed failure

This is the required-CI dependency of the December 10 message notification repair. The owning source is `.github/actions/install-postgres-17/install.sh`, shared by the existing PostgreSQL jobs. No runner, workflow, package pin, database, or production setting is changed here.

The failed accounting shard was [job 149503922161](https://github.com/Smarter-Software-PIQ/Smarter-Poker-Club-Arena/actions/runs/48644733570/job/149503922161). On the AWS-hosted Ubuntu 26.04 image it reported zero rewritten Ubuntu source files, fetched no Ubuntu package indexes, subsequently fetched only PGDG, and refused `build-essential` because no candidate existed. The comparable signup accounting job 149476032128 succeeded on the same Ubuntu image on Azure and fetched the Ubuntu indexes. The failed log does not disclose the exact active AWS source filenames or contents; those remain unobserved.

The source defect is independently reproducible: the installer copied only `/etc/apt/sources.list.d/ubuntu.sources` into its private APT source directory, checking file existence alone. An empty or disabled conventional file can coexist with an active source elsewhere. The copy and `apt-get update` can both succeed while the private view has no Ubuntu repositories. Changing Ubuntu versions would not correct this source-selection assumption.

## Correction and hardening

The original installer now selects active Ubuntu binary entries from `sources.list`, `sources.list.d/*.list`, and `sources.list.d/*.sources`. It selects entries rather than copying entire mixed-repository files. It preserves suites, components, architecture restrictions, and the existing shared mirrorlist. It narrows an omitted legacy signing authority to `/usr/share/keyrings/ubuntu-archive-keyring.gpg`, and refuses a conflicting or empty explicit key, unsafe authentication overrides, mixed mirror authorities, and an empty selected view before invoking APT.

The selector is inside the shared installer so the existing sparse checkouts carry it without another dependency. All four actual APT install/update calls still use the bounded retry owner. The exact PostgreSQL tuple, PGDG checkout key, signature verification, native compiler requirements, and no-default-cluster policy remain in effect.

## Verification and limits

- Restored source from `f33e8287391a6e74d3326365fa34326e1c787f42`; original blobs and all 227 workflow inputs were checked against their Git identities.
- The maintained installer law, mirror suite, PGDG authority suite, and checkout-key law passed **78/78 tests**. The installer law now executes 33 additional selection cases covering both source formats, empty/disabled entries, unrelated sources, explicit signing-key normalization, unsafe trust options, and hosted mirrorlists. Its existing retry and version-tuple cases also passed.
- Real APT `--print-uris update` in an isolated directory reproduced the exact original copy block returning success with zero repository requests. The corrected selector produced the expected Ubuntu release and binary-package index requests. A separate legacy source case proved APT accepts its explicit archive-key normalization. These checks perform no network fetch, package installation, or system APT configuration write.
- `bash -n` and `git diff --check` passed. The changed law runs in the existing required client suite; no optional standalone workflow substitutes for that enforcement.

This proves the selection behavior and the isolated parser behavior. It does not claim the failed runner's unrecorded layout was reproduced byte for byte.

## Hosted qualification refusal and bounded evidence

The first corrected hosted qualification still failed: [Weekly refusal receipt cover, job 149540157586](https://github.com/Smarter-Software-PIQ/Smarter-Poker-Club-Arena/actions/runs/48654974219/job/149540157586), message head `3032d456`, refused at `2026-12-10T21:46:40.488Z`. It ran AWS us-west-2, Ubuntu 26.04 image `20261207.23.1`, and found no eligible active Ubuntu source. The log again did not disclose the actual source layout. The 78 local tests exercised constructed, supported layouts and therefore did not establish compatibility with this unseen provider input. This CI blocker remains unresolved pending that evidence.

The selector's existing refusal now emits a bounded inventory: at most 12 source files, four entries per file, four URIs per entry, and 64 KiB read per file. It shows filenames, byte counts, types, enablement, URI scheme/hostname and approved archive paths, plus a known/absent/other signing-key classification. It never prints credentials, query/fragment contents, arbitrary URL paths, arbitrary key paths, or comments. It retains the refusal and all trust controls; no source fallback or package-install retry is added. Focused tests qualify both redaction and the output bounds. The next hosted result must supply the actual input before a further compatibility correction is justified.

## Ownership and policy

The notification review lane owns this isolated correction; the history lane owns required CI wiring and dependency manifests, and the parent owns submission and protected integration. Portable policy 2.9 was read with root instructions and the installer law, and its integrity check passed (`dc5f397ae48569c86bcdfd7597f51705d5f42af82e903aa4c712f5371e14d038`). No remote or production writes were made by this lane.
