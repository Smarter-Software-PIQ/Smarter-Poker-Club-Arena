# The Engine Watch Keeps Both The DNS Reading And The Probe Path

Date: 2026-12-10

## What Broke

PR 13052 (migration 20261210052723) and PR 13054 (migration 20261210053624) merged within minutes of each other, and both redefined `public.fn_ca_engine_crash_watch_tick()` and `public.fn_ca_engine_crash_watch_step()`. 053624 was written against the bodies from before 052723 and pinned no pre-image. It installed second, so production lost the DNS reading.

Read from production on 2026-12-10:

- Neither function calls `smarter_private.ca_engine_public_dns_reading`.
- Both bodies are byte-identical to 053624's (tick md5 a1f4a17a, step md5 0f3ce4cd, reproduced on native PostgreSQL 16).

As a result, a registration or DNS failure like the one on 2026-12-09 would again alert as an unknown component. `main` was also red: Client Unit Tests failed `the-engine-watch-names-a-public-dns-failure` on 053624.

## The Fix

Migration 20261210104822 installs a three-way merge of both changes. The merge base is what they shared: the tick from 20261204172049 and the step from 20261205210935. The result keeps every line of 053624 and adds every line 052723 added.

One ordering choice is new. The tick takes a failed read's elapsed time before it reads DNS, so the lookup never counts toward the near-prober comparison against the reference round trip.

How it was checked:

- Production's pre-images are pinned. The post-images were read after a validated install on PostgreSQL 16 (tick d2bd3db1, step eea790c4).
- The DNS law now names 053624 as its one lapse. The law requires the restoring file to exist later and carry the reading, and requires that the newest tick and step both carry it.
- The probe-path law still passes on the merged bodies.
