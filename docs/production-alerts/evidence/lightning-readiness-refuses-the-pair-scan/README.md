# lightning-readiness-refuses-the-pair-scan

Row 463404 (Post-Deploy E2E 51453707557). Same failure in runs 51428758318, 51443134965 and 51452023386; absent from
51401174631, before #14159 merged at 19:10Z on 2026-12-23. The runs have other failures that this does not touch.

Scratch PostgreSQL 16, the four functions from `supabase/bootstrap/pokeriq-20261203.sql`, then the patch block of
20261223142320, then this migration. Readiness and scan hashes equal production's (read 2026-12-24 00:14Z).

| state                | Lightning functions reading horse identity that readiness does not recognise |
| -------------------- | ---------------------------------------------------------------------------- |
| December 3           | none                                                                         |
| after #14159         | `fn_lightning_integrity_scan`                                                |
| after this migration | none; readiness md5 `667232bfe5b1c37a5d8cea91306498ea`                       |
| migration run twice  | refused, predecessor mismatch                                                |

The law test, with patches read as definitions, fails without the migration and passes with it.
