# tests/the-2xl-disk-keeps-its-floor.law.test.ts

The 2XL cutover runbook records Stage 2 (disk IOPS and throughput reduction) as refused for 2XL, with a floor of 6,000 IOPS and 300 MiB/s, and requires seven consecutive days of the headroom gate before any lowering; the headroom script's gate stays at most 0.8 of provisioned IOPS. Lowering the disk together with the compute on 2026-12-13 pinned reads at 150 MiB/s and stalled hand commits (2026-12-16 and 2026-12-17).
