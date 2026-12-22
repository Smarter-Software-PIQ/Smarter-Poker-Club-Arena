# tests/search-ux-and-live-wallet-phase2.law.test.tsx

Enforces Phase 1 and Phase 2 search hygiene and live-wallet resilience laws:
internal tab-switch search resets across multi-tab dashboards and modals,
browser autofill/spellcheck suppression, Escape-to-clear, bfcache (`pageshow`)
search reset, `SearchPage` `?q=` URL parameter hygiene, mobile 768px `16px`
search font-size floor, proactive expiring-JWT refresh before Realtime joins,
`pageshow`/`ca:native-resume`/`connectionchange` wake probes, raw
`supabase.channel` failure retirement and bounded backoff recovery, `50ms`
wallet event burst coalescing, cross-tab `BroadcastChannel` wallet cache sync
with strict `userId` isolation, monotonic `walletMutationEpoch`
read-your-own-writes protection, monotonic `tx_seq` zero-roundtrip
`wallet_snapshot` ingestion, and the read-only live-wallet recovery SLO gate.
