# Club Arena Static Origin

`https://smarter.poker/hub/club-arena` is routed to the Club Arena-owned static origin at `https://ca-static.smarter.poker`. The built bundle is never copied into World Hub and is never published through Vercel.

| Contract         | Value                                                                                                   |
| ---------------- | ------------------------------------------------------------------------------------------------------- |
| Production host  | Hetzner Club Arena origin                                                                               |
| Release root     | `/srv/club-arena/releases/<ca_sha>/`                                                                    |
| Active release   | `/srv/club-arena/current`                                                                               |
| Asset pool       | `/srv/club-arena/pool/{assets,fonts}/`                                                                  |
| Publisher        | `.github/workflows/publish-club-arena.yml`                                                              |
| Runtime identity | Unprivileged `ci` user with pinned host key                                                             |
| Credential store | Club Arena GitHub Actions secrets named `CA_ORIGIN_SSH_KEY`, `CA_ORIGIN_HOST`, and `CA_ORIGIN_HOST_KEY` |

The publisher uploads a complete immutable release, verifies its provenance, atomically swaps `current`, and retains prior hashed assets so tabs already open at a poker table do not lose chunks mid-hand. The World Hub only routes the public path to this origin.

Every change travels through a reviewed Club Arena branch and protected `main`. A normal merge invokes the publisher. A manual recovery uses the default-branch-only repository event `publish-club-arena`; never use branch-authored workflow dispatch, workstation SSH, direct symlink changes, World Hub copies, or Vercel.

If a release must be reversed, revert the defective change through a reviewed commit on `main` and publish that new forward commit. Production provenance is verified at both endpoints:

- `https://ca-static.smarter.poker/build-info.json`
- `https://smarter.poker/hub/club-arena/build-info.json`

`Caddyfile` in this directory is the disaster-recovery declaration for a newly provisioned origin. It is not a workstation deployment mechanism. Infrastructure configuration changes require their own reviewed, fail-closed Club Arena automation before they may alter the host.

**Site config install (2026-12-10).** `private-record-gateway.caddy-preimage` is the site config the host runs. The one publisher (`publish-club-arena-transaction.yml`, job `publish-to-origin`) installs it after the bundle is verified, through `.github/scripts/origin-config-install.sh`: a compare-and-swap that replaces `/etc/caddy/Caddyfile` only when its bytes are a reviewed predecessor (listed in `SUPERSEDED`), runs `caddy validate` before the swap, reloads, proves the headers locally and puts the previous bytes back on any failure. An unrecognised host file is left untouched and reported as `refused-unknown-host-config`. When you change the preimage, add the outgoing hash to `SUPERSEDED` in the same change. `.github/scripts/origin-security-headers.sh` then reads Strict-Transport-Security, X-Content-Type-Options and Referrer-Policy from outside (exit 0 present, 1 missing, 3 could not read); the hourly audit reads them through `origin-contract.sh`. No frame policy is set here: the World Hub rewrite passes origin headers through and already sends `X-Frame-Options: SAMEORIGIN` and `frame-ancestors 'self'`.

**Replacing the origin host.** A new box, a rebuild or an image restore changes `/etc/machine-id`, and the private-record gateway then refuses every release because its recorded origin identity is another machine (2026-12-13, issue #13928). Finish any origin replacement by sending component `private-record-inspect` and, when `originIsThisMachine` is the only failed condition, `private-record-rebind`: see "Rebinding after the origin host was replaced" in [PRIVATE-RECORD-GATEWAY.md](PRIVATE-RECORD-GATEWAY.md). Nothing else reports this until a gateway change has waited 48 hours.
