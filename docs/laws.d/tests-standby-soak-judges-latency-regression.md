# tests/standby-soak-judges-latency-regression.law.test.ts

Backup engine certification (`server/standby/standby-engine.sh`) samples between-hand gap, event-loop p99, and DB bulkhead latency inside the existing soak loop, fails closed on missing/corrupted samples or latency regressions, and attaches `latencyRegressionCheck` to the certificate JSON.
