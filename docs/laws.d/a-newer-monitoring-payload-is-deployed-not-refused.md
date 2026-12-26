# tests/a-newer-monitoring-payload-is-deployed-not-refused.law.test.ts

Several merges in one window can change the monitoring payload while Deploy Monitoring is starting. A push run takes the newer payload and deploys it instead of ending red; a recovery event, which names one commit, still refuses (run 51722301128, 2026-12-25).
