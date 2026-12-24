# main-stopped-installs-and-client (alert 463579, 2026-12-24)

**Two separate fixes, #14230 and #14231, each fail a required check on the fault the other one fixes. This branch carries both.**

| Branch | Required check that fails | Why |
|---|---|---|
| #14230 (tripwire) | Client Unit Tests, job 159385700802 | `a-terms-change-never-locks-players-out`: the database does not accept `2026-12-24-8dec828dc0465029` |
| #14231 (terms) | Client Unit Tests, job 159386070877 | `money-tripwire-excludes-horse-funding`: the newest tripwire file drops the horse funding alert |

There is a second dependency. `install-older-merged-first.mjs` never sends a newer file past a refused older one, so
`20261224105002` (terms) cannot install until `20261224035139` (tripwire) does.

## Effect on players (read 11:07Z)

- Client `7de79897e`, the first with the new terms, was published at 10:24:36Z. An earlier board note that nothing was published is wrong.
- `client_error_events`, `TOSAcceptanceModal.onAccept_error`, "Terms have changed. Refresh Club Arena before accepting":
  37 refusals, 5 players, 10:26:09Z to 11:07:04Z, client `ee62c3a7f`.
- `profiles.club_arena_tos_accepted_at` after 10:24:36Z: none.

## Preimages (production, read 11:09Z)

| Function | Hash the file expects | Live |
|---|---|---|
| `fn_ca_money_tripwire` (body) | `487c9d18628cb4640469e2ada3cba926` | same |
| `fn_ca_accept_terms_revision` (definition) | `9dcf44c97c893e4c606f3b5292a546d1` | same |
