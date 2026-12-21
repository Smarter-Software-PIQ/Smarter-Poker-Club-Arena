# server/src/services/ploLightningPostHumanDemandCache.law.test.ts

All three engine readers of fn_plo_lightning_post_human_demand share a WeakMap-keyed single-flight coalescer and 3,000 ms defensive-cloning cache that never caches errors and preserves exact RPC source pins.
