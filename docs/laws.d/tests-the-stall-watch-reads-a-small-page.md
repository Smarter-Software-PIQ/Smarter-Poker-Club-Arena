# tests/the-stall-watch-reads-a-small-page.law.test.ts

The ten-second table watch in the database reads `/metrics/stall-watch`, never the whole of `/metrics` unless the engine answers 404, and that page carries exactly the families `fn_ca_table_stall_watch_ingest` and `fn_ca_safety_net_counters_ingest` parse, written by the same lines as the full scrape.
