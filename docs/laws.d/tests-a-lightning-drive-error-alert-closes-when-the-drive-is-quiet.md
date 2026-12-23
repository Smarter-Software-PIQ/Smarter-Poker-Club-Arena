# tests/a-lightning-drive-error-alert-closes-when-the-drive-is-quiet.law.test.ts

`public.fn_lightning_alert_sweep` re-measures open `drive_error` warnings in Section C and resolves them once the alert is at least `GREATEST(alert_window_ms, 15 minutes)` old, the cluster is not `frozen`, holds no `pending` `cash_cluster_conversion`, and has recorded zero `lightning_drive_error` events across that quiet window, re-arming Section B3's `resolved_at` watermark for future lock bursts.
