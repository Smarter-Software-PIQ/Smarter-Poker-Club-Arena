# tests/a-sign-in-device-record-stays-off-the-browser.law.test.ts

The sign-in device record (account_sign_in_devices) and the account security audit (account_security_events) from 20261211200557 have row-level security with owner-only reads, no browser role may write either or read the device key, the audit refuses UPDATE, DELETE and TRUNCATE, and the four account-security functions execute for the service role only (World Hub calls them after verifying the caller's own session).
