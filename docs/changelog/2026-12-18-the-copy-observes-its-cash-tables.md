# 2026-12-18 - Lightning hands could be dealt on the Backup copy but never settled

Production records each table's club, union and privacy as the row is written
(`union_pnl_inventory_events`), and Lightning settlement reads that record to
prove whose books a hand belongs to. The Backup seed loads tables with their
triggers suspended and does not copy the record, so every Lightning hand on the
copy was refused with `original_lightning_game_scope_unproven` and voided ten
minutes later. Certification therefore never exercised Lightning settlement.

The seed now gives each copied cash table the `baseline` observation the record
already defines, through production's own projection.

Measured on the running copy: 206 hands formed and 0 settled, with all 104 open
cash tables unobserved. After the same insert was run there at 19:39 CST, the
next hand formed (19:42 CST) settled. Production is not touched.
