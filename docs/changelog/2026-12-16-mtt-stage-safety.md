# Preserve accepted tournament stages and verify stack evidence

The engine previously treated a withdrawn multi-day capability as proof of ordinary single-day play. A sealed plan now requires an explicit continuation decision when admission closes. Missing or invalid evidence stops that transition. The database checks the accepted operation, plan and tournament identity and still requires readiness for new plans. The stage transition verifies the written stack for each surviving seat before accepting a bag.

Install ordinary migration 20261216182322 before engine adoption. The engine alone uses the new continuation RPC. This change does not enable creation, edit existing chip counts or turn on multi-flight play.
