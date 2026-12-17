# Preserve accepted tournament stages and verify stack evidence

The engine previously treated a withdrawn multi-day capability as proof of ordinary single-day play. A sealed plan now requires an explicit continuation decision when admission closes. Missing or invalid evidence stops that transition. The database checks the accepted operation, plan and tournament identity and still requires readiness for new plans. The stage transition verifies the written stack for each surviving seat before accepting a bag.

Install ordinary migration 20261216182322 before engine adoption. The engine alone uses the new continuation RPC. This change does not enable creation, edit existing chip counts or turn on multi-flight play.

Ordinary migration 20261216200206 adds an on-demand list of qualifiers. Event participants and authorized operators with a current session can page through the display names attached to verified stage bags. The list omits identifiers, seat numbers, stacks and rankings. A missing or inconsistent record prevents disclosure. The previous top-ten preview stays separate.
