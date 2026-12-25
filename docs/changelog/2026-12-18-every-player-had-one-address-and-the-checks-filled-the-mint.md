# Every player had one address, and our own checks filled the mint ceiling (2026-12-18)

Root-cause work on the 2026-12-17 digest ("71 production verification checks failed", four overdue drift incidents).

## Every player was recorded as one address (2026-12-12 to 2026-12-18)

**What broke.** From 7:01 PM Central on 2026-12-12 the engine recorded every socket as `::ffff:172.17.0.1`. All
players shared one flood-guard bucket (120 attempts a minute, so busy minutes refused innocent people and the
World Hub socket probe with "Rate Limited"), any two people at one table were flagged as sharing an IP (273 flags),
and the multi-account detector lost its address signal.

**Why.** #13288 began trusting `X-Forwarded-For` from a loopback peer only. The engine runs in a container: its peer is
Docker's bridge gateway, never loopback. The tests used a loopback peer, so they passed.

**Fix.** `server/src/transport/trustedProxyPeer.ts` trusts loopback and the container's own default gateway, read
from the kernel's route table. A proxy that names no client yields no address, never its own.

**Guard.** `server/src/transport/everyPlayerHasTheirOwnAddress.law.test.ts` runs on the peer production has.
The flags raised on the proxy's address are dismissed with the reason written on each one.

## The platform's own checks filled the mint ceiling

**What broke.** New clubs were refused ("over the rolling ceiling of 25000000"), so the production sweep could not
create its test club, fell back to a real one and failed dozens of checks. The burn-velocity watch filed incidents.

**Why.** Every test club is granted 100,000 chips and returns all of them minutes later. The ceiling counted the
grant and not the return; the watch did the opposite. #13541 multiplied the clubs per publish by four.

**Fix.** A grant whose whole 100,000 is back in `chip_retirement`, to the chip, is left out of both. Anything short
of that counts as before. The digest no longer lists a settled Diamond Spins day as an unexplained movement.

**Guard.** `tests/a-returned-certification-grant-is-not-issuance.law.test.ts`.

## Checks that were wrong about a healthy product

- The sweep kept the total dollar-sign ban after the VIP price ruling. It now holds the display layer's rule
  (`tests/the-sweep-reads-the-dollar-rule-the-app-renders.law.test.ts`).
- The hero celebration proof allowed five seconds for a Bad Beat Jackpot dialog the table delays by three, and
  went red when a newer release was published during the proof. Only a forward publish is now no verdict
  (`tests/unit/postDeployE2EConcurrency.test.ts`).
